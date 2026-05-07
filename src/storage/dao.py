"""DAO：数据访问对象（简化版，直接提供便捷函数）"""

from __future__ import annotations

import json
from collections.abc import Iterable
from datetime import timedelta

from sqlalchemy import and_, func, not_, or_, select
from sqlalchemy.orm import Session, joinedload

from src.storage.models import (
    Article,
    ArticleAnalysis,
    CurationAiRun,
    CurationAiTopicIdea,
    FeedSource,
)
from src.utils.time import now_cst

# ---------- FeedSource ----------

def upsert_feed_source(
    session: Session,
    *,
    name: str,
    url: str,
    group_name: str | None = None,
) -> tuple[FeedSource, bool]:
    """按 URL upsert 订阅源，返回 (对象, 是否新建)"""
    existing = session.execute(select(FeedSource).where(FeedSource.url == url)).scalar_one_or_none()
    if existing:
        if existing.name != name:
            existing.name = name
        if group_name and existing.group_name != group_name:
            existing.group_name = group_name
        return existing, False

    src = FeedSource(name=name, url=url, group_name=group_name, is_active=True)
    session.add(src)
    session.flush()
    return src, True


def list_active_sources(session: Session) -> list[FeedSource]:
    stmt = select(FeedSource).where(FeedSource.is_active.is_(True))
    return list(session.execute(stmt).scalars())


def list_sources(
    session: Session,
    *,
    group: str | None = None,
    active: bool | None = None,
    q: str | None = None,
    page: int = 1,
    page_size: int = 50,
) -> tuple[list[FeedSource], int]:
    """列出订阅源（分页 + 筛选），返回 (items, total)"""
    conditions = []
    if group is not None:
        conditions.append(FeedSource.group_name == group)
    if active is not None:
        conditions.append(FeedSource.is_active.is_(active))
    if q:
        like = f"%{q}%"
        conditions.append(or_(FeedSource.name.like(like), FeedSource.url.like(like)))

    where_clause = and_(*conditions) if conditions else None

    # 统计总数
    count_stmt = select(func.count(FeedSource.id))
    if where_clause is not None:
        count_stmt = count_stmt.where(where_clause)
    total = session.execute(count_stmt).scalar_one()

    # 分页查询
    page = max(page, 1)
    page_size = max(1, min(page_size, 200))
    list_stmt = select(FeedSource).order_by(FeedSource.id.asc())
    if where_clause is not None:
        list_stmt = list_stmt.where(where_clause)
    list_stmt = list_stmt.limit(page_size).offset((page - 1) * page_size)
    items = list(session.execute(list_stmt).scalars())
    return items, int(total)


def list_groups(session: Session) -> list[str]:
    """所有已使用的分组名"""
    stmt = (
        select(FeedSource.group_name)
        .where(FeedSource.group_name.isnot(None))
        .distinct()
        .order_by(FeedSource.group_name.asc())
    )
    return [r[0] for r in session.execute(stmt).all() if r[0]]


def get_feed_source(session: Session, source_id: int) -> FeedSource | None:
    return session.get(FeedSource, source_id)


def get_feed_source_by_url(session: Session, url: str) -> FeedSource | None:
    """根据 URL 查找订阅源"""
    return session.execute(select(FeedSource).where(FeedSource.url == url)).scalar_one_or_none()


def create_feed_source(
    session: Session,
    *,
    name: str,
    url: str,
    group_name: str | None = None,
    is_active: bool = True,
) -> FeedSource:
    src = FeedSource(name=name, url=url, group_name=group_name, is_active=is_active)
    session.add(src)
    session.flush()
    return src


def update_feed_source(
    session: Session,
    source_id: int,
    *,
    name: str | None = None,
    group_name: str | None = None,
    is_active: bool | None = None,
) -> FeedSource | None:
    src = session.get(FeedSource, source_id)
    if not src:
        return None
    if name is not None:
        src.name = name
    if group_name is not None:
        src.group_name = group_name or None
    if is_active is not None:
        src.is_active = is_active
    return src


def delete_feed_source(session: Session, source_id: int) -> bool:
    src = session.get(FeedSource, source_id)
    if not src:
        return False
    session.delete(src)
    return True


def toggle_feed_source(session: Session, source_id: int) -> FeedSource | None:
    src = session.get(FeedSource, source_id)
    if not src:
        return None
    src.is_active = not src.is_active
    return src


def mark_source_fetched(session: Session, source_id: int, success: bool) -> None:
    src = session.get(FeedSource, source_id)
    if not src:
        return
    src.last_fetched_at = now_cst()
    if success:
        src.fail_count = 0
    else:
        src.fail_count += 1


# ---------- Article ----------

def article_url_exists(session: Session, url: str) -> bool:
    stmt = select(Article.id).where(Article.url == url)
    return session.execute(stmt).first() is not None


def insert_articles(session: Session, articles: Iterable[Article]) -> tuple[int, list[int]]:
    """批量插入，遇到 URL 冲突自动跳过，返回 (实际插入数, 新文章 id 列表)"""
    added: list[Article] = []
    for art in articles:
        if article_url_exists(session, art.url):
            continue
        session.add(art)
        added.append(art)
    session.flush()
    new_ids = [art.id for art in added if art.id is not None]
    return len(added), new_ids


def get_article_by_id(session: Session, article_id: int) -> Article | None:
    stmt = (
        select(Article)
        .options(joinedload(Article.article_analysis))
        .where(Article.id == article_id)
    )
    return session.execute(stmt).scalar_one_or_none()


def list_articles_paginated(
    session: Session,
    *,
    page: int = 1,
    page_size: int = 20,
    source_id: int | None = None,
    group: str | None = None,
    has_transcript: bool | None = None,
    q: str | None = None,
    days: int | None = None,
    min_score: float | None = None,
    youtube_kind: str | None = None,
) -> tuple[list[Article], int]:
    """分页+筛选+搜索，返回 (items, total)"""
    conditions = []
    if source_id is not None:
        conditions.append(Article.source_id == source_id)
    if group is not None:
        sub_ids = select(FeedSource.id).where(FeedSource.group_name == group)
        conditions.append(Article.source_id.in_(sub_ids))
    if has_transcript is not None:
        conditions.append(Article.has_transcript.is_(has_transcript))
    if q:
        like = f"%{q}%"
        conditions.append(Article.title.like(like))
    if days is not None and days > 0:
        since = now_cst() - timedelta(days=days)
        # 优先用 fetched_at（一定有值）以兼容缺失 published_at 的文章
        conditions.append(Article.fetched_at >= since)
    if min_score is not None:
        scored_article_ids = select(ArticleAnalysis.article_id).where(
            ArticleAnalysis.overall_score.is_not(None),
            ArticleAnalysis.overall_score >= min_score,
        )
        conditions.append(Article.id.in_(scored_article_ids))
    if youtube_kind is not None:
        is_short = Article.url.like("%youtube.com/shorts/%")
        is_live = Article.url.like("%youtube.com/live/%")
        is_video = or_(
            Article.url.like("%youtu.be/%"),
            Article.url.like("%youtube.com/watch?%"),
            Article.url.like("%youtube.com/embed/%"),
            Article.url.like("%youtube.com/v/%"),
        )
        if youtube_kind == "short":
            conditions.append(is_short)
        elif youtube_kind == "live":
            conditions.append(is_live)
        elif youtube_kind == "video":
            conditions.append(or_(is_video, and_(Article.url.like("%youtube.com/%"), not_(or_(is_short, is_live)))))

    where_clause = and_(*conditions) if conditions else None

    count_stmt = select(func.count(Article.id))
    if where_clause is not None:
        count_stmt = count_stmt.where(where_clause)
    total = session.execute(count_stmt).scalar_one()

    page = max(page, 1)
    page_size = max(1, min(page_size, 200))

    list_stmt = select(Article).options(
        joinedload(Article.article_analysis)
    ).order_by(
        Article.published_at.desc().nullslast(),
        Article.fetched_at.desc(),
    )
    if where_clause is not None:
        list_stmt = list_stmt.where(where_clause)
    list_stmt = list_stmt.limit(page_size).offset((page - 1) * page_size)
    items = list(session.execute(list_stmt).scalars())
    return items, int(total)


def list_curated_articles(
    session: Session,
    *,
    days: int = 7,
    min_score: float = 5.0,
) -> list[Article]:
    """按时间窗口返回可用于聚合选题的文章。"""
    days = max(days, 1)
    since = now_cst() - timedelta(days=days)
    effective_time = func.coalesce(Article.published_at, Article.fetched_at)
    stmt = (
        select(Article)
        .join(ArticleAnalysis, ArticleAnalysis.article_id == Article.id)
        .options(joinedload(Article.article_analysis), joinedload(Article.source))
        .where(
            ArticleAnalysis.overall_score.is_not(None),
            ArticleAnalysis.overall_score >= min_score,
            effective_time >= since,
        )
        .order_by(
            effective_time.desc(),
            ArticleAnalysis.overall_score.desc(),
            Article.fetched_at.desc(),
        )
    )
    return list(session.execute(stmt).scalars().unique())


def count_articles_by_day(session: Session, days: int = 7) -> list[tuple[str, int]]:
    """近 N 天每日采集的文章数，返回 [(YYYY-MM-DD, count), ...]，按日期升序且补 0"""
    since = now_cst().date() - timedelta(days=days - 1)
    stmt = (
        select(func.date(Article.fetched_at), func.count(Article.id))
        .where(func.date(Article.fetched_at) >= since.isoformat())
        .group_by(func.date(Article.fetched_at))
    )
    day_map = {str(row[0]): int(row[1]) for row in session.execute(stmt).all()}
    result: list[tuple[str, int]] = []
    for i in range(days):
        d = since + timedelta(days=i)
        key = d.isoformat()
        result.append((key, day_map.get(key, 0)))
    return result


def top_sources_by_recent_articles(session: Session, days: int = 7, limit: int = 10) -> list[dict]:
    """最近 N 天发文最多的订阅源"""
    since = now_cst() - timedelta(days=days)
    stmt = (
        select(
            FeedSource.id,
            FeedSource.name,
            FeedSource.group_name,
            func.count(Article.id).label("cnt"),
        )
        .join(Article, Article.source_id == FeedSource.id)
        .where(Article.fetched_at >= since)
        .group_by(FeedSource.id)
        .order_by(func.count(Article.id).desc())
        .limit(limit)
    )
    return [
        {"id": r[0], "name": r[1], "group_name": r[2], "count": int(r[3])}
        for r in session.execute(stmt).all()
    ]


# ---------- ArticleAnalysis ----------

def upsert_article_analysis(session: Session, analysis) -> object:
    """保存或更新文章分析结果"""
    from src.storage.models import ArticleAnalysis as AnalysisModel
    existing = session.execute(
        select(AnalysisModel).where(AnalysisModel.article_id == analysis.article_id)
    ).scalar_one_or_none()
    if existing:
        for field in ["article_lang", "one_sentence_summary", "summary_zh", "summary_en",
                      "main_points", "key_quotes", "domain", "domain_probabilities", "tags",
                      "score_topic", "score_content", "score_depth", "score_practicality",
                      "score_innovation", "score_expression", "overall_score", "improvements", "analyzed_at"]:
            setattr(existing, field, getattr(analysis, field))
        session.flush()
        return existing
    session.add(analysis)
    session.flush()
    return analysis


# ---------- Curation AI ----------

def create_curation_ai_run(
    session: Session,
    *,
    days: int,
    min_score: float,
    article_ids: list[int],
    aggregated_analysis: dict,
    coverage_check: dict,
    topic_ideas: list[dict],
) -> CurationAiRun:
    run = CurationAiRun(
        days=days,
        min_score=min_score,
        article_ids=json.dumps(article_ids, ensure_ascii=False),
        article_count=len(article_ids),
        aggregated_analysis=json.dumps(aggregated_analysis, ensure_ascii=False),
        coverage_check=json.dumps(coverage_check, ensure_ascii=False),
    )
    session.add(run)
    session.flush()
    for position, idea in enumerate(topic_ideas, start=1):
        session.add(
            CurationAiTopicIdea(
                run_id=run.id,
                position=position,
                title=idea["title"],
                angle=idea["core_message"],
                title_options=json.dumps(
                    [item["title"] for item in idea["title_options"]],
                    ensure_ascii=False,
                ),
                target_platform=idea["target_platform"],
                content_outline=json.dumps(
                    [item["point"] for item in idea["content_skeleton"]["body"]],
                    ensure_ascii=False,
                ),
                source_refs=json.dumps(idea["related_article_ids"], ensure_ascii=False),
                differentiator=idea["differentiator"],
                engagement_hook=idea["engagement_hook"],
                difficulty=idea["difficulty"],
                short_video_friendly=idea["short_video_friendly"],
                payload=json.dumps(idea, ensure_ascii=False),
            )
        )
    session.flush()
    session.refresh(run)
    return get_curation_ai_run(session, run.id) or run


def get_latest_curation_ai_run(
    session: Session,
    *,
    days: int | None = None,
    min_score: float | None = None,
) -> CurationAiRun | None:
    stmt = select(CurationAiRun).options(joinedload(CurationAiRun.topic_ideas))
    if days is not None:
        stmt = stmt.where(CurationAiRun.days == days)
    if min_score is not None:
        stmt = stmt.where(CurationAiRun.min_score == min_score)
    stmt = stmt.order_by(CurationAiRun.created_at.desc(), CurationAiRun.id.desc()).limit(1)
    return session.execute(stmt).unique().scalar_one_or_none()


def list_curation_ai_runs(
    session: Session,
    *,
    limit: int = 12,
) -> list[CurationAiRun]:
    stmt = (
        select(CurationAiRun)
        .options(joinedload(CurationAiRun.topic_ideas))
        .order_by(CurationAiRun.created_at.desc(), CurationAiRun.id.desc())
        .limit(max(1, limit))
    )
    return list(session.execute(stmt).unique().scalars())


def get_curation_ai_run(session: Session, run_id: int) -> CurationAiRun | None:
    stmt = (
        select(CurationAiRun)
        .options(joinedload(CurationAiRun.topic_ideas))
        .where(CurationAiRun.id == run_id)
    )
    return session.execute(stmt).unique().scalar_one_or_none()


def get_curation_ai_topic_idea(session: Session, idea_id: int) -> CurationAiTopicIdea | None:
    return session.get(CurationAiTopicIdea, idea_id)


def update_curation_ai_topic_idea(
    session: Session,
    idea_id: int,
    *,
    is_favorite: bool | None = None,
    is_adopted: bool | None = None,
) -> CurationAiTopicIdea | None:
    idea = session.get(CurationAiTopicIdea, idea_id)
    if idea is None:
        return None
    if is_favorite is not None:
        idea.is_favorite = is_favorite
    if is_adopted is not None:
        idea.is_adopted = is_adopted
    session.flush()
    return idea
