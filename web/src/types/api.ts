export type FeedSource = {
  id: number;
  name: string;
  url: string;
  group_name: string | null;
  is_active: boolean;
  last_fetched_at: string | null;
  fail_count: number;
  created_at: string;
};

export type FeedSourceCreate = {
  name: string;
  url: string;
  group_name?: string | null;
  is_active?: boolean;
};

export type FeedSourceUpdate = {
  name?: string | null;
  group_name?: string | null;
  is_active?: boolean | null;
};

export type Article = {
  id: number;
  source_id: number;
  source_name: string | null;
  source_group: string | null;
  title: string;
  url: string;
  summary: string | null;
  author: string | null;
  published_at: string | null;
  fetched_at: string;
  has_transcript: boolean;
  transcript_lang: string | null;
  youtube_kind: 'short' | 'video' | 'live' | null;
  transcript_status: string;
  transcript_error: string | null;
  transcript_started_at: string | null;
  transcript_finished_at: string | null;
  // AI 分析摘要
  ai_domain: string | null;
  ai_tags: string[];
  ai_overall_score: number | null;
  ai_one_sentence_summary: string | null;
};

export type ArticleDetail = Article & {
  content: string | null;
  transcript_is_auto: boolean;
  transcript_fetched_at: string | null;
  translated_text: string | null;
  translation_lang: string | null;
  audio_url: string | null;
  audio_duration: string | null;
  cover_image_url: string | null;
};

export type ArticleTranscript = {
  article_id: number;
  lang: string | null;
  is_auto: boolean;
  path: string | null;
  text: string;
};

export type TranslationResult = {
  translated_text: string;
  translation_lang: string;
};

export type FetchContentResult = {
  content: string | null;
  fetched: boolean;
  method: string;
  processing: boolean;
  status: string | null;
};

export type CuratedFacet = {
  name: string;
  count: number;
  avg_score: number | null;
};

export type CuratedSource = {
  id: number | null;
  name: string;
  group_name: string | null;
  count: number;
  avg_score: number | null;
};

export type CuratedDayGroup = {
  date: string;
  count: number;
  avg_score: number | null;
  items: Article[];
};

export type CuratedContent = {
  days: number;
  min_score: number;
  start_date: string;
  end_date: string;
  total_articles: number;
  avg_score: number | null;
  top_domains: CuratedFacet[];
  top_tags: CuratedFacet[];
  top_sources: CuratedSource[];
  top_articles: Article[];
  daily_groups: CuratedDayGroup[];
};

export type CurationAiResult = {
  run_id: number;
  days: number;
  min_score: number;
  article_ids: number[];
  article_count: number;
  aggregated_analysis: {
    theme_clusters: {
      name: string;
      description: string;
      article_count: number;
      articles: {
        id: number;
        title: string;
        source_name: string | null;
        overall_score: number | null;
      }[];
      core_viewpoints: string[];
      internal_differences: string[];
      top_quotes: {
        quote: string;
        source_article_id: number;
      }[];
    }[];
    opinion_spectrum: {
      consensus: {
        viewpoint: string;
        supporting_count: number;
        supporting_article_ids: number[];
      }[];
      controversy: {
        topic: string;
        side_a: string;
        side_a_article_ids: number[];
        side_b: string;
        side_b_article_ids: number[];
      }[];
      blind_spots: string[];
      weak_signals: {
        signal: string;
        source_article_ids: number[];
        why_notable: string;
      }[];
    };
    audience_gaps: {
      covered_audiences: string;
      people_gaps: string[];
      scenario_gaps: string[];
      depth_gaps: {
        topic: string;
        current_depth: string;
        potential_depth: string;
      }[];
    };
    reusable_material: {
      golden_quotes: {
        quote: string;
        source_article_id: number;
        potential_use: string;
      }[];
      high_score_references: {
        article_id: number;
        title: string;
        score: number;
        summary: string;
        reference_value: string;
      }[];
    };
    timing_assessment: {
      time_distribution: string;
      underlying_trend: string;
      trend_stage: string;
      stage_evidence: string;
      time_sensitive_topics: {
        topic: string;
        urgency: string;
        reason: string;
      }[];
      evergreen_topics: string[];
    };
  };
  topic_ideas: {
    id: number;
    position: number;
    title: string;
    core_message: string;
    source_type: string;
    source_detail: string;
    related_article_ids: number[];
    title_options: {
      title: string;
      style: string;
      why: string;
    }[];
    target_platform: string;
    platform_reason: string;
    suggested_writing_approach: {
      style: string;
      reason: string;
      target_audience: string;
      desired_reader_reaction: string;
    };
    content_skeleton: {
      opening: string;
      body: {
        point: string;
        method: string;
        source_ref: string;
      }[];
      climax: string;
      closing: string;
    };
    differentiator: string;
    engagement_hook: string;
    difficulty: number;
    short_video_friendly: boolean;
    priority: string;
    priority_reason: string;
    is_favorite: boolean;
    is_adopted: boolean;
  }[];
  coverage_check: {
    source_type_distribution: Record<string, number>;
    platform_distribution: Record<string, number>;
    short_video_count: number;
    style_diversity_check: string;
  };
  created_at: string;
  updated_at: string;
};

export type CurationAiRunSummary = {
  run_id: number;
  days: number;
  min_score: number;
  article_count: number;
  favorite_idea_count: number;
  adopted_idea_count: number;
  preview_topics: string[];
  preview_clusters: string[];
  created_at: string;
  updated_at: string;
};

export type PageResponse<T> = {
  total: number;
  page: number;
  page_size: number;
  items: T[];
};

export type JobResult = {
  ok: boolean;
  stats: Record<string, number>;
};

export type ImportOpmlResult = {
  total: number;
  inserted: number;
  updated: number;
};

export type TopSource = {
  id: number;
  name: string;
  group_name: string | null;
  count: number;
};

export type TrendPoint = {
  date: string;
  count: number;
};

export type OverviewStats = {
  sources_total: number;
  sources_active: number;
  articles_total: number;
  articles_with_transcript: number;
  last_fetched_at: string | null;
  trend_7d: TrendPoint[];
  top_sources: TopSource[];
};

export type RssProcessingRun = {
  id: number;
  trigger_type: string;
  status: string;
  sources_total: number;
  processed_sources: number;
  inserted_articles: number;
  failed_sources: number;
  started_at: string;
  finished_at: string | null;
  updated_at: string;
};

export type RssProcessingStats = {
  total_articles: number;
  completed_articles: number;
  blocked_articles: number;
  content_ready: number;
  content_pending: number;
  transcript_required: number;
  transcript_ready: number;
  transcript_processing: number;
  transcript_pending: number;
  transcript_failed: number;
  analysis_ready: number;
  analysis_pending: number;
};

export type RssProcessingArticle = {
  id: number;
  title: string;
  source_name: string | null;
  source_group: string | null;
  fetched_at: string;
  published_at: string | null;
  requires_transcript: boolean;
  content_status: string;
  transcript_status: string;
  analysis_status: string;
  current_stage: string;
  current_stage_label: string;
  ai_overall_score: number | null;
};

export type RssProcessingOverview = {
  run: RssProcessingRun | null;
  stats: RssProcessingStats;
  items: RssProcessingArticle[];
};

// ---------- Writer ----------

export type WriterTopicInput = {
  title: string;
  core_message?: string;
  source_type?: string;
  source_detail?: string;
  content_skeleton_opening?: string;
  content_skeleton_body?: string[];
  content_skeleton_climax?: string;
  content_skeleton_closing?: string;
  differentiator?: string;
  engagement_hook?: string;
  writing_style?: string;
  target_audience?: string;
  platform_reason?: string;
  desired_reader_reaction?: string;
  title_options?: string[];
  related_themes?: string[];
  related_articles?: string[];
  related_article_contents?: string[];
  related_viewpoints?: string[];
  source_evidence?: string[];
  related_quotes?: string[];
};

export type WriterTweetItem = {
  content: string;
  angle: string;
  hook_type: string;
};

export type WriterThreadPost = {
  position: number;
  content: string;
  role: string;
  visual_type: string;
  image_prompt: string;
  image_caption: string;
  transition_to_next: string;
};

export type WriterArticleBlock = {
  type: string;
  text: string;
  level: number;
  items: string[];
  title: string;
  variant: string;
  image_prompt: string;
  caption: string;
  alt: string;
};

export type WriterAgent = {
  id: string;
  type: 'api' | 'cli';
  label: string;
  description: string;
  provider: string;
  model: string;
  available: boolean;
  version: string | null;
  model_options: Array<{ id: string; label: string }>;
  reasoning_options: Array<{ id: string; label: string }>;
};

export type WriterSkill = {
  id: string;
  name: string;
  description: string;
  triggers: string[];
  mode: string;
  platform: string;
  scenario: string;
  tone: string;
  structure: string;
  evidence_policy: string;
  title_strategy: string;
  cta_style: string;
  anti_patterns: string[];
};
