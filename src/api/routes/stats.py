"""统计路由 /api/stats/*"""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from src.api.deps import get_db_session
from src.api.schemas import (
    OverviewStatsOut,
    RssProcessingArticleOut,
    RssProcessingOverviewOut,
    RssProcessingRunOut,
    RssProcessingStatsOut,
    TopSourceOut,
    TrendPointOut,
)
from src.storage import dao
from src.storage.models import Article, FeedSource, RssFetchRun
from src.transcriber.youtube_utils import is_youtube_url

router = APIRouter(prefix="/api/stats", tags=["stats"])


@router.get("/overview", response_model=OverviewStatsOut)
def overview(session: Session = Depends(get_db_session)) -> OverviewStatsOut:
    sources_total = session.execute(select(func.count(FeedSource.id))).scalar_one()
    sources_active = session.execute(
        select(func.count(FeedSource.id)).where(FeedSource.is_active.is_(True))
    ).scalar_one()
    articles_total = session.execute(select(func.count(Article.id))).scalar_one()
    articles_with_transcript = session.execute(
        select(func.count(Article.id)).where(Article.has_transcript.is_(True))
    ).scalar_one()
    last_fetched_at = session.execute(select(func.max(FeedSource.last_fetched_at))).scalar_one()

    trend_raw = dao.count_articles_by_day(session, days=7)
    top = dao.top_sources_by_recent_articles(session, days=7, limit=5)

    return OverviewStatsOut(
        sources_total=int(sources_total),
        sources_active=int(sources_active),
        articles_total=int(articles_total),
        articles_with_transcript=int(articles_with_transcript),
        last_fetched_at=last_fetched_at,
        trend_7d=[TrendPointOut(date=d, count=c) for d, c in trend_raw],
        top_sources=[TopSourceOut(**row) for row in top],
    )


@router.get("/top-sources", response_model=list[TopSourceOut])
def top_sources(
    days: int = Query(7, ge=1, le=90),
    limit: int = Query(10, ge=1, le=50),
    session: Session = Depends(get_db_session),
) -> list[TopSourceOut]:
    rows = dao.top_sources_by_recent_articles(session, days=days, limit=limit)
    return [TopSourceOut(**row) for row in rows]


@router.get("/rss-processing", response_model=RssProcessingOverviewOut)
def rss_processing_overview(
    run_id: int | None = Query(None, ge=1),
    session: Session = Depends(get_db_session),
) -> RssProcessingOverviewOut:
    run_stmt = select(RssFetchRun).order_by(RssFetchRun.started_at.desc(), RssFetchRun.id.desc())
    if run_id is not None:
        run_stmt = select(RssFetchRun).where(RssFetchRun.id == run_id)
    else:
        run_stmt = run_stmt.limit(1)
    run = session.execute(run_stmt).scalars().first()
    if run is None:
        return RssProcessingOverviewOut()

    article_ids = _load_article_ids(run.article_ids)
    if not article_ids:
        return RssProcessingOverviewOut(
            run=_run_to_out(run),
            stats=RssProcessingStatsOut(),
            items=[],
        )

    article_stmt = (
        select(Article)
        .options(joinedload(Article.source), joinedload(Article.article_analysis))
        .where(Article.id.in_(article_ids))
    )
    article_rows = session.execute(article_stmt).unique().scalars().all()
    article_map = {article.id: article for article in article_rows}
    ordered_articles = [article_map[article_id] for article_id in article_ids if article_id in article_map]

    stats = RssProcessingStatsOut(total_articles=len(ordered_articles))
    items: list[RssProcessingArticleOut] = []

    for article in ordered_articles:
        item = _build_processing_item(article)
        items.append(item)

        if item.content_status == "ready":
            stats.content_ready += 1
        else:
            stats.content_pending += 1

        if item.requires_transcript:
            stats.transcript_required += 1
            if item.transcript_status == "ready":
                stats.transcript_ready += 1
            elif item.transcript_status == "processing":
                stats.transcript_processing += 1
            elif item.transcript_status in {"failed", "unavailable", "unsupported"}:
                stats.transcript_failed += 1
                stats.blocked_articles += 1
            else:
                stats.transcript_pending += 1

        if item.analysis_status == "ready":
            stats.analysis_ready += 1
            stats.completed_articles += 1
        else:
            stats.analysis_pending += 1

    return RssProcessingOverviewOut(
        run=_run_to_out(run),
        stats=stats,
        items=items,
    )


def _run_to_out(run: RssFetchRun) -> RssProcessingRunOut:
    return RssProcessingRunOut(
        id=run.id,
        trigger_type=run.trigger_type,
        status=run.status,
        sources_total=run.sources_total,
        processed_sources=run.processed_sources,
        inserted_articles=run.inserted_articles,
        failed_sources=run.failed_sources,
        started_at=run.started_at,
        finished_at=run.finished_at,
        updated_at=run.updated_at,
    )


def _load_article_ids(raw_article_ids: str) -> list[int]:
    try:
        value = json.loads(raw_article_ids or "[]")
    except json.JSONDecodeError:
        return []
    return [int(item) for item in value if isinstance(item, int | float)]


def _build_processing_item(article: Article) -> RssProcessingArticleOut:
    requires_transcript = bool(article.audio_url) or is_youtube_url(article.url)
    content_ready = _has_ready_content(article)
    transcript_status = article.transcript_status or "idle"
    analysis_ready = article.article_analysis is not None

    if analysis_ready:
        current_stage = "completed"
        current_stage_label = "AI 分析完成"
    elif requires_transcript:
        if transcript_status == "processing":
            current_stage = "transcribing"
            current_stage_label = "转写中"
        elif transcript_status == "ready":
            current_stage = "analyzing"
            current_stage_label = "等待 AI 分析"
        elif transcript_status in {"failed", "unavailable", "unsupported"}:
            current_stage = "blocked"
            current_stage_label = "转写受阻"
        else:
            current_stage = "queued"
            current_stage_label = "等待转写"
    elif content_ready:
        current_stage = "analyzing"
        current_stage_label = "等待 AI 分析"
    else:
        current_stage = "fetching_content"
        current_stage_label = "补全文中"

    return RssProcessingArticleOut(
        id=article.id,
        title=article.title,
        source_name=article.source.name if article.source else None,
        source_group=article.source.group_name if article.source else None,
        fetched_at=article.fetched_at,
        published_at=article.published_at,
        requires_transcript=requires_transcript,
        content_status="ready" if content_ready else "pending",
        transcript_status=transcript_status if requires_transcript else "not_required",
        analysis_status="ready" if analysis_ready else "pending",
        current_stage=current_stage,
        current_stage_label=current_stage_label,
        ai_overall_score=article.article_analysis.overall_score if article.article_analysis else None,
    )


def _has_ready_content(article: Article) -> bool:
    content = (article.content or "").strip()
    if len(content) < 100:
        return False
    return not _is_youtube_placeholder_content(content)


def _is_youtube_placeholder_content(content: str) -> bool:
    return len(content) <= 200 and "概要 プレスルーム 著作権" in content
