"""ORM 模型定义

只实现当前系统所需核心表：feed_sources、articles、article_analyses、rss_fetch_runs、curation_ai_runs。
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

from src.utils.time import now_cst


class Base(DeclarativeBase):
    pass


class FeedSource(Base):
    __tablename__ = "feed_sources"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    url: Mapped[str] = mapped_column(String(1024), nullable=False, unique=True)
    group_name: Mapped[str | None] = mapped_column(String(64), default=None)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    last_fetched_at: Mapped[datetime | None] = mapped_column(DateTime, default=None)
    fail_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now_cst, nullable=False)

    articles: Mapped[list[Article]] = relationship(back_populates="source", cascade="all, delete-orphan")

    def __repr__(self) -> str:
        return f"<FeedSource id={self.id} name={self.name!r} active={self.is_active}>"


class Article(Base):
    __tablename__ = "articles"
    __table_args__ = (
        Index("ix_articles_published_at", "published_at"),
        Index("ix_articles_source_id", "source_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_id: Mapped[int] = mapped_column(ForeignKey("feed_sources.id"), nullable=False)
    title: Mapped[str] = mapped_column(String(1024), nullable=False)
    url: Mapped[str] = mapped_column(String(1024), nullable=False, unique=True)
    summary: Mapped[str | None] = mapped_column(Text, default=None)
    content: Mapped[str | None] = mapped_column(Text, default=None)
    author: Mapped[str | None] = mapped_column(String(255), default=None)
    published_at: Mapped[datetime | None] = mapped_column(DateTime, default=None)
    fetched_at: Mapped[datetime] = mapped_column(DateTime, default=now_cst, nullable=False)
    has_transcript: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    transcript_path: Mapped[str | None] = mapped_column(String(1024), default=None)
    transcript_lang: Mapped[str | None] = mapped_column(String(16), default=None)
    transcript_is_auto: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    transcript_fetched_at: Mapped[datetime | None] = mapped_column(DateTime, default=None)
    transcript_attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    transcript_status: Mapped[str] = mapped_column(String(32), default="idle", nullable=False)
    transcript_error: Mapped[str | None] = mapped_column(Text, default=None)
    transcript_started_at: Mapped[datetime | None] = mapped_column(DateTime, default=None)
    transcript_finished_at: Mapped[datetime | None] = mapped_column(DateTime, default=None)
    translated_text: Mapped[str | None] = mapped_column(Text, default=None)
    translation_lang: Mapped[str | None] = mapped_column(String(16), default=None)
    translated_at: Mapped[datetime | None] = mapped_column(DateTime, default=None)

    # 播客专属字段
    audio_url: Mapped[str | None] = mapped_column(String(2048), default=None)    # enclosure mp3/m4a 直链
    audio_duration: Mapped[str | None] = mapped_column(String(32), default=None) # "1:23:45" 格式
    cover_image_url: Mapped[str | None] = mapped_column(String(2048), default=None) # 单集封面图

    source: Mapped[FeedSource] = relationship(back_populates="articles")
    article_analysis: Mapped[ArticleAnalysis | None] = relationship(
        back_populates="article", cascade="all, delete-orphan"
    )


class ArticleAnalysis(Base):
    """文章全面分析结果（七步分析流程输出）"""
    __tablename__ = "article_analyses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    article_id: Mapped[int] = mapped_column(ForeignKey("articles.id"), nullable=False, unique=True)

    # 基础信息
    article_lang: Mapped[str | None] = mapped_column(String(16), default=None)  # zh / en

    # 内容分析结果
    one_sentence_summary: Mapped[str | None] = mapped_column(Text, default=None)
    summary_zh: Mapped[str | None] = mapped_column(Text, default=None)
    summary_en: Mapped[str | None] = mapped_column(Text, default=None)
    main_points: Mapped[str | None] = mapped_column(Text, default=None)   # JSON: [{point, explanation}]
    key_quotes: Mapped[str | None] = mapped_column(Text, default=None)    # JSON: [str]

    # 领域分类
    domain: Mapped[str | None] = mapped_column(String(32), default=None)  # 编程技术/AI/产品设计/商业科技/个人成长/综合
    domain_probabilities: Mapped[str | None] = mapped_column(Text, default=None)  # JSON: {domain: prob}
    tags: Mapped[str | None] = mapped_column(Text, default=None)          # JSON: [str]

    # 六维评分（0-10）
    score_topic: Mapped[float | None] = mapped_column(default=None)       # 选题价值
    score_content: Mapped[float | None] = mapped_column(default=None)     # 内容质量
    score_depth: Mapped[float | None] = mapped_column(default=None)       # 深度分析
    score_practicality: Mapped[float | None] = mapped_column(default=None) # 实用价值
    score_innovation: Mapped[float | None] = mapped_column(default=None)  # 创新程度
    score_expression: Mapped[float | None] = mapped_column(default=None)  # 表达质量
    overall_score: Mapped[float | None] = mapped_column(default=None)     # 综合评分

    # 元数据
    analyzed_at: Mapped[datetime | None] = mapped_column(DateTime, default=None)
    improvements: Mapped[str | None] = mapped_column(Text, default=None)  # 优化说明

    article: Mapped[Article] = relationship(back_populates="article_analysis")

    def __repr__(self) -> str:
        return f"<ArticleAnalysis article_id={self.article_id} domain={self.domain} score={self.overall_score}>"


class RssFetchRun(Base):
    __tablename__ = "rss_fetch_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    trigger_type: Mapped[str] = mapped_column(String(32), default="manual", nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="running", nullable=False)
    sources_total: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    processed_sources: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    inserted_articles: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    failed_sources: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    article_ids: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    started_at: Mapped[datetime] = mapped_column(DateTime, default=now_cst, nullable=False)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, default=None)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=now_cst, onupdate=now_cst, nullable=False)


class CurationAiRun(Base):
    __tablename__ = "curation_ai_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    days: Mapped[int] = mapped_column(Integer, nullable=False)
    min_score: Mapped[float] = mapped_column(nullable=False)
    article_ids: Mapped[str] = mapped_column(Text, nullable=False)
    article_count: Mapped[int] = mapped_column(Integer, nullable=False)
    aggregated_analysis: Mapped[str] = mapped_column(Text, nullable=False)
    coverage_check: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now_cst, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=now_cst, onupdate=now_cst, nullable=False)

    topic_ideas: Mapped[list[CurationAiTopicIdea]] = relationship(
        back_populates="run",
        cascade="all, delete-orphan",
        order_by="CurationAiTopicIdea.position.asc()",
    )


class CurationAiTopicIdea(Base):
    __tablename__ = "curation_ai_topic_ideas"
    __table_args__ = (
        Index("ix_curation_ai_topic_ideas_run_id", "run_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("curation_ai_runs.id"), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    title: Mapped[str] = mapped_column(String(512), nullable=False)
    angle: Mapped[str] = mapped_column(Text, nullable=False)
    title_options: Mapped[str] = mapped_column(Text, nullable=False)
    target_platform: Mapped[str] = mapped_column(String(32), nullable=False)
    content_outline: Mapped[str] = mapped_column(Text, nullable=False)
    source_refs: Mapped[str] = mapped_column(Text, nullable=False)
    differentiator: Mapped[str] = mapped_column(Text, nullable=False)
    engagement_hook: Mapped[str] = mapped_column(Text, nullable=False)
    difficulty: Mapped[int] = mapped_column(Integer, nullable=False)
    short_video_friendly: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    payload: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
    is_favorite: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_adopted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now_cst, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=now_cst, onupdate=now_cst, nullable=False)

    run: Mapped[CurationAiRun] = relationship(back_populates="topic_ideas")
