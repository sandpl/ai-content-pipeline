"""Pydantic 响应模型（API 层，与 ORM 解耦）"""

from __future__ import annotations

from datetime import datetime
from typing import Generic, TypeVar

from pydantic import BaseModel, ConfigDict, Field

T = TypeVar("T")


# ---------- FeedSource ----------


class FeedSourceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    url: str
    group_name: str | None = None
    is_active: bool
    last_fetched_at: datetime | None = None
    fail_count: int = 0
    created_at: datetime


class FeedSourceCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    url: str = Field(..., min_length=1, max_length=1024)
    group_name: str | None = Field(None, max_length=64)
    is_active: bool = True


class FeedSourceUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=255)
    group_name: str | None = Field(None, max_length=64)
    is_active: bool | None = None


# ---------- Article ----------


class ArticleOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    source_id: int
    source_name: str | None = None
    source_group: str | None = None
    title: str
    url: str
    summary: str | None = None
    author: str | None = None
    published_at: datetime | None = None
    fetched_at: datetime
    has_transcript: bool
    transcript_lang: str | None = None
    youtube_kind: str | None = None
    transcript_status: str = "idle"
    transcript_error: str | None = None
    transcript_started_at: datetime | None = None
    transcript_finished_at: datetime | None = None
    # AI 分析摘要（列表页展示用）
    ai_domain: str | None = None
    ai_tags: list[str] = []
    ai_overall_score: float | None = None
    ai_one_sentence_summary: str | None = None


class ArticleDetailOut(ArticleOut):
    content: str | None = None
    transcript_is_auto: bool = False
    transcript_fetched_at: datetime | None = None
    translated_text: str | None = None
    translation_lang: str | None = None
    audio_url: str | None = None
    audio_duration: str | None = None
    cover_image_url: str | None = None


class ArticleTranscriptOut(BaseModel):
    article_id: int
    lang: str | None = None
    is_auto: bool = False
    path: str | None = None
    text: str


# ---------- Translation ----------


class TranslationRequest(BaseModel):
    target_lang: str = "zh"


class TranslationResult(BaseModel):
    translated_text: str
    translation_lang: str


# ---------- Content Fetch ----------


class FetchContentRequest(BaseModel):
    force: bool = False  # 强制重新抓取，忽略已有缓存


class FetchContentResult(BaseModel):
    content: str | None
    fetched: bool
    method: str = "trafilatura"  # "trafilatura" | "browser" | "cache"
    processing: bool = False
    status: str | None = None


# ---------- Article Analysis（七步分析流程结果）----------


class ArticleAnalysisOut(BaseModel):
    """文章全面分析结果（七步流程输出）"""

    # 基础信息
    article_lang: str | None = None

    # 内容分析
    one_sentence_summary: str | None = None
    summary_zh: str | None = None
    summary_en: str | None = None
    main_points: list[dict] = []        # [{point, explanation}]
    key_quotes: list[str] = []

    # 领域分类
    domain: str | None = None
    domain_probabilities: dict = {}
    tags: list[str] = []

    # 六维评分（0-10）
    score_topic: float | None = None        # 选题价值
    score_content: float | None = None      # 内容质量
    score_depth: float | None = None        # 深度分析
    score_practicality: float | None = None # 实用价值
    score_innovation: float | None = None   # 创新程度
    score_expression: float | None = None   # 表达质量
    overall_score: float | None = None

    analyzed_at: datetime | None = None
    improvements: str | None = None


class CurationAiGenerateRequest(BaseModel):
    days: int = Field(ge=1, le=90)
    min_score: float = Field(ge=0, le=10)
    article_ids: list[int] = Field(default_factory=list, min_length=2, max_length=600)


class CurationSelectedArticleOut(BaseModel):
    id: int
    title: str
    source_name: str | None = None
    overall_score: float | None = None


class CurationQuoteReferenceOut(BaseModel):
    quote: str
    source_article_id: int


class CurationThemeClusterOut(BaseModel):
    name: str
    description: str
    article_count: int
    articles: list[CurationSelectedArticleOut] = Field(default_factory=list)
    core_viewpoints: list[str] = Field(default_factory=list)
    internal_differences: list[str] = Field(default_factory=list)
    top_quotes: list[CurationQuoteReferenceOut] = Field(default_factory=list)


class CurationConsensusPointOut(BaseModel):
    viewpoint: str
    supporting_count: int
    supporting_article_ids: list[int] = Field(default_factory=list)


class CurationControversyPointOut(BaseModel):
    topic: str
    side_a: str
    side_a_article_ids: list[int] = Field(default_factory=list)
    side_b: str
    side_b_article_ids: list[int] = Field(default_factory=list)


class CurationWeakSignalOut(BaseModel):
    signal: str
    source_article_ids: list[int] = Field(default_factory=list)
    why_notable: str


class CurationOpinionSpectrumOut(BaseModel):
    consensus: list[CurationConsensusPointOut] = Field(default_factory=list)
    controversy: list[CurationControversyPointOut] = Field(default_factory=list)
    blind_spots: list[str] = Field(default_factory=list)
    weak_signals: list[CurationWeakSignalOut] = Field(default_factory=list)


class CurationDepthGapOut(BaseModel):
    topic: str
    current_depth: str
    potential_depth: str


class CurationAudienceGapsOut(BaseModel):
    covered_audiences: str
    people_gaps: list[str] = Field(default_factory=list)
    scenario_gaps: list[str] = Field(default_factory=list)
    depth_gaps: list[CurationDepthGapOut] = Field(default_factory=list)


class CurationGoldenQuoteOut(BaseModel):
    quote: str
    source_article_id: int
    potential_use: str


class CurationHighScoreReferenceOut(BaseModel):
    article_id: int
    title: str
    score: float
    summary: str
    reference_value: str


class CurationReusableMaterialOut(BaseModel):
    golden_quotes: list[CurationGoldenQuoteOut] = Field(default_factory=list)
    high_score_references: list[CurationHighScoreReferenceOut] = Field(default_factory=list)


class CurationTimeSensitiveTopicOut(BaseModel):
    topic: str
    urgency: str
    reason: str


class CurationTimingAssessmentOut(BaseModel):
    time_distribution: str
    underlying_trend: str
    trend_stage: str
    stage_evidence: str
    time_sensitive_topics: list[CurationTimeSensitiveTopicOut] = Field(default_factory=list)
    evergreen_topics: list[str] = Field(default_factory=list)

class CurationAggregatedAnalysisOut(BaseModel):
    theme_clusters: list[CurationThemeClusterOut] = Field(default_factory=list)
    opinion_spectrum: CurationOpinionSpectrumOut
    audience_gaps: CurationAudienceGapsOut
    reusable_material: CurationReusableMaterialOut
    timing_assessment: CurationTimingAssessmentOut


class CurationTopicTitleOptionOut(BaseModel):
    title: str = ""
    style: str = ""
    why: str = ""


class CurationWritingApproachOut(BaseModel):
    style: str = ""
    reason: str = ""
    target_audience: str = ""
    desired_reader_reaction: str = ""


class CurationContentBodyBlockOut(BaseModel):
    point: str = ""
    method: str = ""
    source_ref: str = ""


class CurationContentSkeletonOut(BaseModel):
    opening: str = ""
    body: list[CurationContentBodyBlockOut] = Field(default_factory=list)
    climax: str = ""
    closing: str = ""


class CurationTopicIdeaOut(BaseModel):
    title: str = ""
    core_message: str = ""
    source_type: str = ""
    source_detail: str = ""
    related_article_ids: list[int] = Field(default_factory=list)
    title_options: list[CurationTopicTitleOptionOut] = Field(default_factory=list)
    target_platform: str = ""
    platform_reason: str = ""
    short_video_friendly: bool = False
    suggested_writing_approach: CurationWritingApproachOut = Field(
        default_factory=CurationWritingApproachOut
    )
    content_skeleton: CurationContentSkeletonOut = Field(default_factory=CurationContentSkeletonOut)
    differentiator: str = ""
    engagement_hook: str = ""
    difficulty: int = Field(default=3, ge=1, le=5)
    priority: str = ""
    priority_reason: str = ""


class CurationSavedTopicIdeaOut(CurationTopicIdeaOut):
    id: int
    position: int
    is_favorite: bool = False
    is_adopted: bool = False


class CurationCoverageCheckOut(BaseModel):
    source_type_distribution: dict[str, int] = Field(default_factory=dict)
    platform_distribution: dict[str, int] = Field(default_factory=dict)
    short_video_count: int = 0
    style_diversity_check: str = ""


class CurationAiResultOut(BaseModel):
    run_id: int
    days: int
    min_score: float
    article_ids: list[int]
    article_count: int
    aggregated_analysis: CurationAggregatedAnalysisOut
    topic_ideas: list[CurationSavedTopicIdeaOut]
    coverage_check: CurationCoverageCheckOut
    created_at: datetime
    updated_at: datetime


class CurationAiGenerateResponse(CurationAiResultOut):
    pass


class CurationAiResultResponse(CurationAiResultOut):
    pass


class CurationAiRunSummaryOut(BaseModel):
    run_id: int
    days: int
    min_score: float
    article_count: int
    favorite_idea_count: int = 0
    adopted_idea_count: int = 0
    preview_topics: list[str] = []
    preview_clusters: list[str] = []
    created_at: datetime
    updated_at: datetime


class CurationTopicIdeaUpdateRequest(BaseModel):
    is_favorite: bool | None = None
    is_adopted: bool | None = None


class CurationTopicIdeaUpdateResponse(CurationSavedTopicIdeaOut):
    run_id: int


class CuratedFacetOut(BaseModel):
    name: str
    count: int
    avg_score: float | None = None


class CuratedSourceOut(BaseModel):
    id: int | None = None
    name: str
    group_name: str | None = None
    count: int
    avg_score: float | None = None


class CuratedDayGroupOut(BaseModel):
    date: str
    count: int
    avg_score: float | None = None
    items: list[ArticleOut]


class CuratedContentOut(BaseModel):
    days: int
    min_score: float
    start_date: str
    end_date: str
    total_articles: int
    avg_score: float | None = None
    top_domains: list[CuratedFacetOut]
    top_tags: list[CuratedFacetOut]
    top_sources: list[CuratedSourceOut]
    top_articles: list[ArticleOut]
    daily_groups: list[CuratedDayGroupOut]


# ---------- 通用 ----------


class PageResponse(BaseModel, Generic[T]):
    total: int
    page: int
    page_size: int
    items: list[T]


class JobResultOut(BaseModel):
    ok: bool = True
    stats: dict


class ImportOpmlResult(BaseModel):
    total: int
    inserted: int
    updated: int


class GroupsOut(BaseModel):
    groups: list[str]


# ---------- Stats ----------


class TopSourceOut(BaseModel):
    id: int
    name: str
    group_name: str | None = None
    count: int


class TrendPointOut(BaseModel):
    date: str
    count: int


class OverviewStatsOut(BaseModel):
    sources_total: int
    sources_active: int
    articles_total: int
    articles_with_transcript: int
    last_fetched_at: datetime | None = None
    trend_7d: list[TrendPointOut]
    top_sources: list[TopSourceOut]


class RssProcessingRunOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    trigger_type: str
    status: str
    sources_total: int
    processed_sources: int
    inserted_articles: int
    failed_sources: int
    started_at: datetime
    finished_at: datetime | None = None
    updated_at: datetime


class RssProcessingStatsOut(BaseModel):
    total_articles: int = 0
    completed_articles: int = 0
    blocked_articles: int = 0
    content_ready: int = 0
    content_pending: int = 0
    transcript_required: int = 0
    transcript_ready: int = 0
    transcript_processing: int = 0
    transcript_pending: int = 0
    transcript_failed: int = 0
    analysis_ready: int = 0
    analysis_pending: int = 0


class RssProcessingArticleOut(BaseModel):
    id: int
    title: str
    source_name: str | None = None
    source_group: str | None = None
    fetched_at: datetime
    published_at: datetime | None = None
    requires_transcript: bool = False
    content_status: str
    transcript_status: str
    analysis_status: str
    current_stage: str
    current_stage_label: str
    ai_overall_score: float | None = None


class RssProcessingOverviewOut(BaseModel):
    run: RssProcessingRunOut | None = None
    stats: RssProcessingStatsOut = Field(default_factory=RssProcessingStatsOut)
    items: list[RssProcessingArticleOut] = []


# ---------- Writer（内容写作） ----------


class WriterTopicInput(BaseModel):
    """前端传入的选题上下文"""

    title: str
    core_message: str = ""
    source_type: str = ""
    source_detail: str = ""
    content_skeleton_opening: str = ""
    content_skeleton_body: list[str] = Field(default_factory=list)
    content_skeleton_climax: str = ""
    content_skeleton_closing: str = ""
    differentiator: str = ""
    engagement_hook: str = ""
    writing_style: str = ""
    target_audience: str = ""
    platform_reason: str = ""
    desired_reader_reaction: str = ""
    title_options: list[str] = Field(default_factory=list)
    related_themes: list[str] = Field(default_factory=list)
    related_articles: list[str] = Field(default_factory=list)
    related_article_contents: list[str] = Field(default_factory=list)
    related_viewpoints: list[str] = Field(default_factory=list)
    source_evidence: list[str] = Field(default_factory=list)
    related_quotes: list[str] = Field(default_factory=list)


class WriterStreamRequest(BaseModel):
    """SSE 流式生成请求"""

    mode: str  # "tweets" | "thread" | "article"
    topics: list[WriterTopicInput]
    count: int = 5
    agent_id: str | None = None
    model: str | None = None
    reasoning: str | None = None
    skill_id: str | None = None
    conversation: list[WriterConversationMessage] = Field(default_factory=list)
    user_message: str | None = None
    latest_result: dict | None = None
    latest_text: str | None = None
    response_mode: str = Field(default="structured", pattern="^(chat|structured)$")


class WriterConversationMessage(BaseModel):
    role: str = Field(pattern="^(user|assistant)$")
    content: str = Field(default="", min_length=1)


class WriterAgentOut(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    type: str = "api"  # "api" | "cli"
    label: str
    description: str = ""
    provider: str = ""
    model: str = ""
    available: bool = True
    version: str | None = None
    model_options: list[dict[str, str]] = Field(default_factory=list)
    reasoning_options: list[dict[str, str]] = Field(default_factory=list)


class WriterSkillOut(BaseModel):
    id: str
    name: str
    description: str = ""
    triggers: list[str] = []
    mode: str = ""
    platform: str = ""
    scenario: str = "general"
    tone: str = ""
    structure: str = ""
    evidence_policy: str = ""
    title_strategy: str = ""
    cta_style: str = ""
    anti_patterns: list[str] = []
