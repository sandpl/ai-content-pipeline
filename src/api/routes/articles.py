"""文章路由 /api/articles/*"""

from __future__ import annotations

import json
from collections import defaultdict
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from src.api.deps import get_db_session, get_settings
from src.api.schemas import (
    ArticleAnalysisOut,
    ArticleDetailOut,
    ArticleOut,
    ArticleTranscriptOut,
    CuratedContentOut,
    CuratedDayGroupOut,
    CuratedFacetOut,
    CuratedSourceOut,
    CurationAiGenerateRequest,
    CurationAiGenerateResponse,
    CurationAiResultResponse,
    CurationAiRunSummaryOut,
    CurationSavedTopicIdeaOut,
    CurationTopicIdeaUpdateRequest,
    CurationTopicIdeaUpdateResponse,
    FetchContentRequest,
    FetchContentResult,
    PageResponse,
    TranslationRequest,
    TranslationResult,
)
from src.collector.content_fetcher import fetch_full_text
from src.config import Settings
from src.llm import build_llm_client, translate_text
from src.llm.article_analyzer import ArticleAnalyzer
from src.llm.curation_generator import CurationGenerationError, CurationGenerator
from src.storage import dao
from src.storage.models import (
    Article,
    ArticleAnalysis,
    CurationAiRun,
    CurationAiTopicIdea,
    FeedSource,
)
from src.transcriber.transcriber import TranscriberService
from src.transcriber.youtube_utils import get_youtube_kind, is_youtube_url
from src.utils.time import now_cst

router = APIRouter(prefix="/api/articles", tags=["articles"])


def _run_transcript_fill(settings: Settings, article_id: int) -> None:
    TranscriberService(settings).process_article(article_id, mark_started=False)


def _hydrate_article_out(session: Session, art: Article) -> ArticleOut:
    src = art.source or session.get(FeedSource, art.source_id)
    data = ArticleOut.model_validate(art)
    data.source_name = src.name if src else None
    data.source_group = src.group_name if src else None
    data.youtube_kind = get_youtube_kind(art.url)
    # 填充 AI 分析摘要字段
    analysis = art.article_analysis
    if analysis:
        data.ai_domain = analysis.domain
        data.ai_tags = json.loads(analysis.tags) if analysis.tags else []
        data.ai_overall_score = analysis.overall_score
        data.ai_one_sentence_summary = analysis.one_sentence_summary
    return data


def _hydrate_article_detail(session: Session, art: Article) -> ArticleDetailOut:
    src = art.source or session.get(FeedSource, art.source_id)
    data = ArticleDetailOut.model_validate(art)
    data.source_name = src.name if src else None
    data.source_group = src.group_name if src else None
    data.youtube_kind = get_youtube_kind(art.url)
    # 填充 AI 分析摘要字段
    analysis = art.article_analysis
    if analysis:
        data.ai_domain = analysis.domain
        data.ai_tags = json.loads(analysis.tags) if analysis.tags else []
        data.ai_overall_score = analysis.overall_score
        data.ai_one_sentence_summary = analysis.one_sentence_summary
    return data


def _article_effective_time(art: Article):
    return art.published_at or art.fetched_at


def _hydrate_curation_topic_idea(idea: CurationAiTopicIdea) -> CurationSavedTopicIdeaOut:
    payload = json.loads(idea.payload or "{}")
    return CurationSavedTopicIdeaOut(
        id=idea.id,
        position=idea.position,
        is_favorite=idea.is_favorite,
        is_adopted=idea.is_adopted,
        **payload,
    )


def _hydrate_curation_ai_run(run: CurationAiRun) -> CurationAiResultResponse:
    return CurationAiResultResponse(
        run_id=run.id,
        days=run.days,
        min_score=run.min_score,
        article_ids=json.loads(run.article_ids),
        article_count=run.article_count,
        aggregated_analysis=json.loads(run.aggregated_analysis),
        topic_ideas=[_hydrate_curation_topic_idea(idea) for idea in run.topic_ideas],
        coverage_check=json.loads(run.coverage_check or "{}"),
        created_at=run.created_at,
        updated_at=run.updated_at,
    )


def _hydrate_curation_ai_run_summary(run: CurationAiRun) -> CurationAiRunSummaryOut:
    favorite_idea_count = sum(1 for idea in run.topic_ideas if idea.is_favorite)
    adopted_idea_count = sum(1 for idea in run.topic_ideas if idea.is_adopted)
    aggregated_analysis = json.loads(run.aggregated_analysis)
    preview_topics = [idea.title for idea in run.topic_ideas[:2]]
    preview_clusters = [
        item.get("name", "")
        for item in aggregated_analysis.get("theme_clusters", [])[:2]
        if item.get("name")
    ]
    return CurationAiRunSummaryOut(
        run_id=run.id,
        days=run.days,
        min_score=run.min_score,
        article_count=run.article_count,
        favorite_idea_count=favorite_idea_count,
        adopted_idea_count=adopted_idea_count,
        preview_topics=preview_topics,
        preview_clusters=preview_clusters,
        created_at=run.created_at,
        updated_at=run.updated_at,
    )


@router.get("/curation", response_model=CuratedContentOut)
def get_curated_content(
    days: int = Query(7, ge=1, le=90),
    min_score: float = Query(5, ge=0, le=10),
    session: Session = Depends(get_db_session),
) -> CuratedContentOut:
    articles = dao.list_curated_articles(session, days=days, min_score=min_score)
    hydrated = [_hydrate_article_out(session, art) for art in articles]
    score_by_article_id = {
        art.id: art.article_analysis.overall_score
        for art in articles
        if art.article_analysis and art.article_analysis.overall_score is not None
    }

    total_articles = len(hydrated)
    score_total = 0.0
    domain_stats: dict[str, dict[str, float]] = defaultdict(lambda: {"count": 0, "score_total": 0.0})
    tag_stats: dict[str, dict[str, float]] = defaultdict(lambda: {"count": 0, "score_total": 0.0})
    source_stats: dict[tuple[int | None, str, str | None], dict[str, float]] = defaultdict(
        lambda: {"count": 0, "score_total": 0.0}
    )
    daily_groups: dict[str, dict[str, object]] = {}

    for art, data in zip(articles, hydrated, strict=False):
        score = score_by_article_id.get(art.id)
        if score is None:
            continue
        score_total += score

        effective_time = _article_effective_time(art)
        day_key = effective_time.date().isoformat()
        group_entry = daily_groups.setdefault(
            day_key,
            {"items": [], "count": 0, "score_total": 0.0},
        )
        group_entry["items"].append(data)
        group_entry["count"] += 1
        group_entry["score_total"] += score

        analysis = art.article_analysis
        if analysis and analysis.domain:
            stat = domain_stats[analysis.domain]
            stat["count"] += 1
            stat["score_total"] += score
        if analysis and analysis.tags:
            for tag in json.loads(analysis.tags):
                if not tag:
                    continue
                stat = tag_stats[tag]
                stat["count"] += 1
                stat["score_total"] += score

        src = art.source
        source_key = (src.id if src else None, src.name if src else "未知来源", src.group_name if src else None)
        source_stat = source_stats[source_key]
        source_stat["count"] += 1
        source_stat["score_total"] += score

    avg_score = round(score_total / total_articles, 2) if total_articles else None

    def _facet_rows(stats: dict[str, dict[str, float]], limit: int) -> list[CuratedFacetOut]:
        rows = [
            CuratedFacetOut(
                name=name,
                count=int(values["count"]),
                avg_score=round(values["score_total"] / values["count"], 2) if values["count"] else None,
            )
            for name, values in stats.items()
        ]
        rows.sort(key=lambda item: (-item.count, -(item.avg_score or 0), item.name))
        return rows[:limit]

    top_sources = [
        CuratedSourceOut(
            id=source_id,
            name=name,
            group_name=group_name,
            count=int(values["count"]),
            avg_score=round(values["score_total"] / values["count"], 2) if values["count"] else None,
        )
        for (source_id, name, group_name), values in source_stats.items()
    ]
    top_sources.sort(key=lambda item: (-item.count, -(item.avg_score or 0), item.name))

    top_articles = [
        data
        for _, data in sorted(
            zip(articles, hydrated, strict=False),
            key=lambda pair: (
                -(pair[0].article_analysis.overall_score or 0),
                -_article_effective_time(pair[0]).timestamp(),
            ),
        )[:12]
    ]

    day_rows = []
    for date in sorted(daily_groups.keys(), reverse=True):
        group = daily_groups[date]
        count = int(group["count"])
        score_sum = float(group["score_total"])
        day_rows.append(
            CuratedDayGroupOut(
                date=date,
                count=count,
                avg_score=round(score_sum / count, 2) if count else None,
                items=group["items"],
            )
        )

    end_date = now_cst().date().isoformat()
    start_date = min(
        (_article_effective_time(art).date().isoformat() for art in articles),
        default=end_date,
    )

    return CuratedContentOut(
        days=days,
        min_score=min_score,
        start_date=start_date,
        end_date=end_date,
        total_articles=total_articles,
        avg_score=avg_score,
        top_domains=_facet_rows(domain_stats, limit=8),
        top_tags=_facet_rows(tag_stats, limit=12),
        top_sources=top_sources[:8],
        top_articles=top_articles,
        daily_groups=day_rows,
    )


@router.post("/curation/generate", response_model=CurationAiGenerateResponse)
def generate_curated_ai_content(
    body: CurationAiGenerateRequest,
    session: Session = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> CurationAiGenerateResponse:
    article_ids = list(dict.fromkeys(body.article_ids))
    if len(article_ids) < 2:
        raise HTTPException(status_code=400, detail="至少选择 2 篇文章后再进行 AI 聚合分析")

    articles: list[Article] = []
    missing_analysis_ids: list[int] = []
    for article_id in article_ids:
        art = dao.get_article_by_id(session, article_id)
        if art is None:
            raise HTTPException(status_code=404, detail=f"文章不存在：{article_id}")
        if art.article_analysis is None:
            missing_analysis_ids.append(article_id)
            continue
        _ = art.source
        articles.append(art)

    if missing_analysis_ids:
        raise HTTPException(
            status_code=400,
            detail=f"以下文章尚未完成 AI 内容分析：{', '.join(str(item) for item in missing_analysis_ids)}",
        )

    generator = CurationGenerator(settings)
    try:
        result = generator.generate(articles)
    except CurationGenerationError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    saved_run = dao.create_curation_ai_run(
        session,
        days=body.days,
        min_score=body.min_score,
        article_ids=article_ids,
        aggregated_analysis=result.aggregated_analysis.model_dump(),
        coverage_check=result.coverage_check.model_dump(),
        topic_ideas=[idea.model_dump() for idea in result.topic_ideas],
    )
    hydrated = _hydrate_curation_ai_run(saved_run)
    return CurationAiGenerateResponse(**hydrated.model_dump())


@router.get("/curation/ai-result", response_model=CurationAiResultResponse | None)
def get_latest_curated_ai_content(
    days: int | None = Query(None, ge=1, le=90),
    min_score: float | None = Query(None, ge=0, le=10),
    session: Session = Depends(get_db_session),
) -> CurationAiResultResponse | None:
    run = dao.get_latest_curation_ai_run(session, days=days, min_score=min_score)
    if run is None:
        return None
    return _hydrate_curation_ai_run(run)


@router.get("/curation/ai-runs", response_model=list[CurationAiRunSummaryOut])
def list_curated_ai_runs(
    limit: int = Query(12, ge=1, le=50),
    session: Session = Depends(get_db_session),
) -> list[CurationAiRunSummaryOut]:
    runs = dao.list_curation_ai_runs(session, limit=limit)
    return [_hydrate_curation_ai_run_summary(run) for run in runs]


@router.get("/curation/ai-runs/{run_id}", response_model=CurationAiResultResponse)
def get_curated_ai_run(
    run_id: int,
    session: Session = Depends(get_db_session),
) -> CurationAiResultResponse:
    run = dao.get_curation_ai_run(session, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="AI 聚合结果不存在")
    return _hydrate_curation_ai_run(run)


@router.patch("/curation/topic-ideas/{idea_id}", response_model=CurationTopicIdeaUpdateResponse)
def update_curation_topic_idea(
    idea_id: int,
    body: CurationTopicIdeaUpdateRequest,
    session: Session = Depends(get_db_session),
) -> CurationTopicIdeaUpdateResponse:
    if body.is_favorite is None and body.is_adopted is None:
        raise HTTPException(status_code=400, detail="至少提供一个要更新的状态字段")
    idea = dao.update_curation_ai_topic_idea(
        session,
        idea_id,
        is_favorite=body.is_favorite,
        is_adopted=body.is_adopted,
    )
    if idea is None:
        raise HTTPException(status_code=404, detail="选题卡片不存在")
    return CurationTopicIdeaUpdateResponse(
        run_id=idea.run_id,
        **_hydrate_curation_topic_idea(idea).model_dump(),
    )


@router.get("", response_model=PageResponse[ArticleOut])
def list_articles(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
    source_id: int | None = None,
    group: str | None = None,
    has_transcript: bool | None = None,
    q: str | None = None,
    days: int | None = Query(None, ge=1, le=365),
    min_score: float | None = Query(None, ge=0, le=10),
    youtube_kind: Literal["short", "video", "live"] | None = None,
    session: Session = Depends(get_db_session),
) -> PageResponse[ArticleOut]:
    items, total = dao.list_articles_paginated(
        session,
        page=page,
        page_size=page_size,
        source_id=source_id,
        group=group,
        has_transcript=has_transcript,
        q=q,
        days=days,
        min_score=min_score,
        youtube_kind=youtube_kind,
    )
    return PageResponse[ArticleOut](
        total=total,
        page=page,
        page_size=page_size,
        items=[_hydrate_article_out(session, a) for a in items],
    )


@router.get("/{article_id}", response_model=ArticleDetailOut)
def get_article(
    article_id: int,
    session: Session = Depends(get_db_session),
) -> ArticleDetailOut:
    art = dao.get_article_by_id(session, article_id)
    if art is None:
        raise HTTPException(status_code=404, detail="文章不存在")
    return _hydrate_article_detail(session, art)


@router.get("/{article_id}/transcript", response_model=ArticleTranscriptOut)
def get_article_transcript(
    article_id: int,
    session: Session = Depends(get_db_session),
) -> ArticleTranscriptOut:
    art = dao.get_article_by_id(session, article_id)
    if art is None:
        raise HTTPException(status_code=404, detail="文章不存在")
    if not art.has_transcript:
        raise HTTPException(status_code=404, detail="该文章暂无字幕")

    text = ""
    if art.transcript_path:
        p = Path(art.transcript_path)
        if p.exists():
            try:
                text = p.read_text(encoding="utf-8")
            except OSError as e:
                raise HTTPException(status_code=500, detail=f"读取字幕文件失败：{e}") from e
    if not text and art.content:
        # 兜底：当字幕文件缺失时使用入库时落库的纯文本
        text = art.content

    if not text:
        raise HTTPException(status_code=404, detail="字幕文件不可读")

    return ArticleTranscriptOut(
        article_id=art.id,
        lang=art.transcript_lang,
        is_auto=bool(art.transcript_is_auto),
        path=art.transcript_path,
        text=text,
    )


@router.post("/{article_id}/fetch-content", response_model=FetchContentResult)
def fetch_article_content(
    article_id: int,
    background_tasks: BackgroundTasks,
    body: FetchContentRequest = FetchContentRequest(),
    session: Session = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> FetchContentResult:
    art = dao.get_article_by_id(session, article_id)
    if art is None:
        raise HTTPException(status_code=404, detail="文章不存在")

    # 已有足够内容则直接返回缓存（除非 force=True）
    if not body.force and art.content and len(art.content.strip()) > 100:
        return FetchContentResult(
            content=art.content,
            fetched=False,
            method="cache",
            status=art.transcript_status,
        )

    # 音频/视频类型优先补字幕/转写，再回填正文
    if art.audio_url or is_youtube_url(art.url):
        if art.transcript_status == "processing":
            return FetchContentResult(
                content=art.content,
                fetched=False,
                method="processing",
                processing=True,
                status=art.transcript_status,
            )
        art.transcript_attempts += 1
        art.transcript_status = "processing"
        art.transcript_error = None
        art.transcript_started_at = now_cst()
        art.transcript_finished_at = None
        session.commit()
        background_tasks.add_task(_run_transcript_fill, settings, article_id)
        return FetchContentResult(
            content=art.content,
            fetched=False,
            method="processing_started",
            processing=True,
            status="processing",
        )

    # 抓取正文（trafilatura 失败时自动 fallback 到浏览器）
    text = fetch_full_text(art.url)
    if text:
        art.content = text
        session.commit()
        return FetchContentResult(content=text, fetched=True, method="trafilatura", status="ready")
    return FetchContentResult(content=art.content, fetched=False, method="", status=None)


@router.post("/{article_id}/translate", response_model=TranslationResult)
def translate_article(
    article_id: int,
    body: TranslationRequest = TranslationRequest(),
    session: Session = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> TranslationResult:
    art = dao.get_article_by_id(session, article_id)
    if art is None:
        raise HTTPException(status_code=404, detail="文章不存在")

    if art.translated_text and art.translation_lang == body.target_lang:
        return TranslationResult(
            translated_text=art.translated_text,
            translation_lang=art.translation_lang,
        )

    source_text = art.content or ""
    if not source_text:
        raise HTTPException(status_code=400, detail="文章无正文，请先补充正文再翻译")

    llm = build_llm_client(
        provider=settings.llm.provider,
        model=settings.llm.model,
        api_key=settings.llm.api_key,
        base_url=settings.llm.base_url,
        temperature=settings.llm.temperature,
        request_timeout_seconds=settings.llm.request_timeout_seconds,
    )
    translated = translate_text(
        text=source_text,
        target_lang=body.target_lang,
        llm=llm,
        prompt_template=settings.llm.translate_prompt_template,
    )

    art.translated_text = translated
    art.translation_lang = body.target_lang
    art.translated_at = now_cst()
    session.commit()

    return TranslationResult(translated_text=translated, translation_lang=body.target_lang)


@router.get("/{article_id}/analysis", response_model=ArticleAnalysisOut | None)
def get_article_analysis(
    article_id: int,
    session: Session = Depends(get_db_session),
) -> ArticleAnalysisOut | None:
    """获取文章七步分析结果（仅查询，不触发分析）"""
    existing = session.query(ArticleAnalysis).filter_by(article_id=article_id).first()
    if not existing:
        return None
    return _analysis_to_out(existing)


@router.post("/{article_id}/analyze", response_model=ArticleAnalysisOut)
def analyze_article(
    article_id: int,
    body: dict | None = None,
    session: Session = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> ArticleAnalysisOut:
    """触发文章七步 AI 分析流程（分段分析→综合→领域分类→评分→反思→优化）"""
    force = body.get("force", False) if body else False

    art = dao.get_article_by_id(session, article_id)
    if art is None:
        raise HTTPException(status_code=404, detail="文章不存在")

    source_text = (art.content or "").strip()
    if not source_text:
        raise HTTPException(status_code=400, detail="文章无正文，无法分析。请先补充正文。")

    existing = session.query(ArticleAnalysis).filter_by(article_id=article_id).first()
    if existing and not force:
        return _analysis_to_out(existing)

    # 需要 source 关系加载
    _ = art.source

    analyzer = ArticleAnalyzer(settings)
    result = analyzer.analyze(art)

    if existing:
        # 更新已有记录
        for field in [
            "article_lang", "one_sentence_summary", "summary_zh", "summary_en",
            "main_points", "key_quotes", "domain", "domain_probabilities", "tags",
            "score_topic", "score_content", "score_depth", "score_practicality",
            "score_innovation", "score_expression", "overall_score",
            "improvements", "analyzed_at",
        ]:
            setattr(existing, field, getattr(result, field))
        saved = existing
    else:
        session.add(result)
        saved = result

    session.commit()
    session.refresh(saved)
    return _analysis_to_out(saved)


def _analysis_to_out(a: ArticleAnalysis) -> ArticleAnalysisOut:
    return ArticleAnalysisOut(
        article_lang=a.article_lang,
        one_sentence_summary=a.one_sentence_summary,
        summary_zh=a.summary_zh,
        summary_en=a.summary_en,
        main_points=json.loads(a.main_points or "[]"),
        key_quotes=json.loads(a.key_quotes or "[]"),
        domain=a.domain,
        domain_probabilities=json.loads(a.domain_probabilities or "{}"),
        tags=json.loads(a.tags or "[]"),
        score_topic=a.score_topic,
        score_content=a.score_content,
        score_depth=a.score_depth,
        score_practicality=a.score_practicality,
        score_innovation=a.score_innovation,
        score_expression=a.score_expression,
        overall_score=a.overall_score,
        analyzed_at=a.analyzed_at,
        improvements=a.improvements,
    )
