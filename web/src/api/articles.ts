import { apiClient } from './client';
import type {
  Article,
  CurationAiRunSummary,
  CurationAiResult,
  CuratedContent,
  ArticleDetail,
  ArticleTranscript,
  FetchContentResult,
  PageResponse,
  TranslationResult,
} from '@/types/api';

const CURATION_GENERATE_TIMEOUT_MS = 60 * 60 * 1000;

function normalizeTitleOptions(raw: unknown): CurationAiResult['topic_ideas'][number]['title_options'] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (typeof item === 'string') {
        return {
          title: item,
          style: '默认风格',
          why: '历史数据未提供标题策略说明',
        };
      }
      if (!item || typeof item !== 'object') return null;
      const option = item as { title?: unknown; style?: unknown; why?: unknown };
      return {
        title: typeof option.title === 'string' ? option.title : '',
        style: typeof option.style === 'string' ? option.style : '默认风格',
        why: typeof option.why === 'string' ? option.why : '未提供风格说明',
      };
    })
    .filter((item): item is CurationAiResult['topic_ideas'][number]['title_options'][number] => Boolean(item?.title));
}

function normalizeTopicIdea(
  raw: CurationAiResult['topic_ideas'][number] | Record<string, unknown>,
): CurationAiResult['topic_ideas'][number] {
  const legacy = raw as Record<string, unknown>;
  const contentOutline = Array.isArray(legacy.content_outline)
    ? legacy.content_outline.filter((item): item is string => typeof item === 'string')
    : [];
  const sourceRefs = Array.isArray(legacy.source_refs)
    ? legacy.source_refs.filter((item): item is string => typeof item === 'string')
    : [];
  const relatedArticleIds = Array.isArray(legacy.related_article_ids)
    ? legacy.related_article_ids.filter((item): item is number => typeof item === 'number')
    : [];

  return {
    id: typeof legacy.id === 'number' ? legacy.id : 0,
    position: typeof legacy.position === 'number' ? legacy.position : 0,
    title: typeof legacy.title === 'string' ? legacy.title : '未命名选题',
    core_message:
      typeof legacy.core_message === 'string'
        ? legacy.core_message
        : typeof legacy.angle === 'string'
          ? legacy.angle
          : '',
    source_type: typeof legacy.source_type === 'string' ? legacy.source_type : '待识别来源',
    source_detail: typeof legacy.source_detail === 'string' ? legacy.source_detail : '',
    related_article_ids: relatedArticleIds,
    title_options: normalizeTitleOptions(legacy.title_options),
    target_platform: typeof legacy.target_platform === 'string' ? legacy.target_platform : '公众号',
    platform_reason: typeof legacy.platform_reason === 'string' ? legacy.platform_reason : '',
    suggested_writing_approach:
      legacy.suggested_writing_approach && typeof legacy.suggested_writing_approach === 'object'
        ? {
            style:
              typeof (legacy.suggested_writing_approach as Record<string, unknown>).style === 'string'
                ? ((legacy.suggested_writing_approach as Record<string, unknown>).style as string)
                : '分析型',
            reason:
              typeof (legacy.suggested_writing_approach as Record<string, unknown>).reason === 'string'
                ? ((legacy.suggested_writing_approach as Record<string, unknown>).reason as string)
                : '',
            target_audience:
              typeof (legacy.suggested_writing_approach as Record<string, unknown>).target_audience === 'string'
                ? ((legacy.suggested_writing_approach as Record<string, unknown>).target_audience as string)
                : '',
            desired_reader_reaction:
              typeof (legacy.suggested_writing_approach as Record<string, unknown>).desired_reader_reaction ===
              'string'
                ? ((legacy.suggested_writing_approach as Record<string, unknown>).desired_reader_reaction as string)
                : '',
          }
        : {
            style: '分析型',
            reason: '',
            target_audience: '',
            desired_reader_reaction: '',
          },
    content_skeleton:
      legacy.content_skeleton && typeof legacy.content_skeleton === 'object'
        ? {
            opening:
              typeof (legacy.content_skeleton as Record<string, unknown>).opening === 'string'
                ? ((legacy.content_skeleton as Record<string, unknown>).opening as string)
                : '',
            body: Array.isArray((legacy.content_skeleton as Record<string, unknown>).body)
              ? ((legacy.content_skeleton as Record<string, unknown>).body as unknown[])
                  .map((item) => {
                    if (!item || typeof item !== 'object') return null;
                    const block = item as Record<string, unknown>;
                    return {
                      point: typeof block.point === 'string' ? block.point : '',
                      method: typeof block.method === 'string' ? block.method : '',
                      source_ref: typeof block.source_ref === 'string' ? block.source_ref : '',
                    };
                  })
                  .filter(
                    (item): item is CurationAiResult['topic_ideas'][number]['content_skeleton']['body'][number] =>
                      Boolean(item?.point),
                  )
              : contentOutline.map((point, index) => ({
                  point,
                  method: '待补充',
                  source_ref: sourceRefs[index] ?? sourceRefs.join(' / ') ?? '',
                })),
            climax:
              typeof (legacy.content_skeleton as Record<string, unknown>).climax === 'string'
                ? ((legacy.content_skeleton as Record<string, unknown>).climax as string)
                : '',
            closing:
              typeof (legacy.content_skeleton as Record<string, unknown>).closing === 'string'
                ? ((legacy.content_skeleton as Record<string, unknown>).closing as string)
                : '',
          }
        : {
            opening: '',
            body: contentOutline.map((point, index) => ({
              point,
              method: '待补充',
              source_ref: sourceRefs[index] ?? sourceRefs.join(' / ') ?? '',
            })),
            climax: '',
            closing: '',
          },
    differentiator: typeof legacy.differentiator === 'string' ? legacy.differentiator : '',
    engagement_hook: typeof legacy.engagement_hook === 'string' ? legacy.engagement_hook : '',
    difficulty: typeof legacy.difficulty === 'number' ? legacy.difficulty : 3,
    short_video_friendly: Boolean(legacy.short_video_friendly),
    priority: typeof legacy.priority === 'string' ? legacy.priority : '中',
    priority_reason: typeof legacy.priority_reason === 'string' ? legacy.priority_reason : '',
    is_favorite: Boolean(legacy.is_favorite),
    is_adopted: Boolean(legacy.is_adopted),
  };
}

function normalizeCurationAiResult(raw: CurationAiResult): CurationAiResult {
  const aggregated = (raw.aggregated_analysis ?? {}) as Record<string, unknown>;
  const opinionSpectrum = (aggregated.opinion_spectrum ?? {}) as Record<string, unknown>;
  const audienceGaps = (aggregated.audience_gaps ?? {}) as Record<string, unknown>;
  const reusableMaterial = (aggregated.reusable_material ?? {}) as Record<string, unknown>;
  const timingAssessment = (aggregated.timing_assessment ?? {}) as Record<string, unknown>;
  const coverageCheck = (raw.coverage_check ?? {}) as Record<string, unknown>;

  return {
    ...raw,
    aggregated_analysis: {
      theme_clusters: Array.isArray(aggregated.theme_clusters)
        ? (aggregated.theme_clusters as CurationAiResult['aggregated_analysis']['theme_clusters']).map((cluster) => ({
            ...cluster,
            article_count: Array.isArray(cluster.articles) && cluster.articles.length > 0
              ? cluster.articles.length
              : typeof cluster.article_count === 'number'
                ? cluster.article_count
                : 0,
          }))
        : [],
      opinion_spectrum: {
        consensus: Array.isArray(opinionSpectrum.consensus) ? opinionSpectrum.consensus as CurationAiResult['aggregated_analysis']['opinion_spectrum']['consensus'] : [],
        controversy: Array.isArray(opinionSpectrum.controversy) ? opinionSpectrum.controversy as CurationAiResult['aggregated_analysis']['opinion_spectrum']['controversy'] : [],
        blind_spots: Array.isArray(opinionSpectrum.blind_spots) ? opinionSpectrum.blind_spots as string[] : [],
        weak_signals: Array.isArray(opinionSpectrum.weak_signals) ? opinionSpectrum.weak_signals as CurationAiResult['aggregated_analysis']['opinion_spectrum']['weak_signals'] : [],
      },
      audience_gaps: {
        covered_audiences:
          typeof audienceGaps.covered_audiences === 'string' ? audienceGaps.covered_audiences : '',
        people_gaps: Array.isArray(audienceGaps.people_gaps) ? audienceGaps.people_gaps as string[] : [],
        scenario_gaps: Array.isArray(audienceGaps.scenario_gaps) ? audienceGaps.scenario_gaps as string[] : [],
        depth_gaps: Array.isArray(audienceGaps.depth_gaps) ? audienceGaps.depth_gaps as CurationAiResult['aggregated_analysis']['audience_gaps']['depth_gaps'] : [],
      },
      reusable_material: {
        golden_quotes: Array.isArray(reusableMaterial.golden_quotes) ? reusableMaterial.golden_quotes as CurationAiResult['aggregated_analysis']['reusable_material']['golden_quotes'] : [],
        high_score_references: Array.isArray(reusableMaterial.high_score_references) ? reusableMaterial.high_score_references as CurationAiResult['aggregated_analysis']['reusable_material']['high_score_references'] : [],
      },
      timing_assessment: {
        time_distribution:
          typeof timingAssessment.time_distribution === 'string' ? timingAssessment.time_distribution : '',
        underlying_trend:
          typeof timingAssessment.underlying_trend === 'string' ? timingAssessment.underlying_trend : '',
        trend_stage: typeof timingAssessment.trend_stage === 'string' ? timingAssessment.trend_stage : '',
        stage_evidence:
          typeof timingAssessment.stage_evidence === 'string' ? timingAssessment.stage_evidence : '',
        time_sensitive_topics: Array.isArray(timingAssessment.time_sensitive_topics)
          ? timingAssessment.time_sensitive_topics as CurationAiResult['aggregated_analysis']['timing_assessment']['time_sensitive_topics']
          : [],
        evergreen_topics: Array.isArray(timingAssessment.evergreen_topics)
          ? timingAssessment.evergreen_topics as string[]
          : [],
      },
    },
    topic_ideas: Array.isArray(raw.topic_ideas) ? raw.topic_ideas.map(normalizeTopicIdea) : [],
    coverage_check: {
      source_type_distribution:
        coverageCheck.source_type_distribution &&
        typeof coverageCheck.source_type_distribution === 'object'
          ? coverageCheck.source_type_distribution as Record<string, number>
          : {},
      platform_distribution:
        coverageCheck.platform_distribution &&
        typeof coverageCheck.platform_distribution === 'object'
          ? coverageCheck.platform_distribution as Record<string, number>
          : {},
      short_video_count:
        typeof coverageCheck.short_video_count === 'number' ? coverageCheck.short_video_count : 0,
      style_diversity_check:
        typeof coverageCheck.style_diversity_check === 'string'
          ? coverageCheck.style_diversity_check
          : '待生成新的覆盖自检',
    },
  };
}

export type ArticleAnalysisOut = {
  article_lang: string | null;
  one_sentence_summary: string | null;
  summary_zh: string | null;
  summary_en: string | null;
  main_points: { point: string; explanation: string }[];
  key_quotes: string[];
  domain: string | null;
  domain_probabilities: Record<string, number>;
  tags: string[];
  score_topic: number | null;
  score_content: number | null;
  score_depth: number | null;
  score_practicality: number | null;
  score_innovation: number | null;
  score_expression: number | null;
  overall_score: number | null;
  analyzed_at: string | null;
  improvements: string | null;
};

export type ListArticlesParams = {
  page?: number;
  page_size?: number;
  source_id?: number;
  group?: string;
  has_transcript?: boolean;
  youtube_kind?: 'short' | 'video' | 'live';
  q?: string;
  days?: number;
  min_score?: number;
};

export type CuratedContentParams = {
  days?: number;
  min_score?: number;
};

export type CurationAiGenerateParams = {
  days: number;
  min_score: number;
  article_ids: number[];
};

export type CurationTopicIdeaUpdatePayload = {
  is_favorite?: boolean;
  is_adopted?: boolean;
};

export async function listArticles(
  params: ListArticlesParams = {},
): Promise<PageResponse<Article>> {
  const { data } = await apiClient.get<PageResponse<Article>>('/articles', { params });
  return data;
}

export async function getCuratedContent(
  params: CuratedContentParams = {},
): Promise<CuratedContent> {
  const { data } = await apiClient.get<CuratedContent>('/articles/curation', { params });
  return data;
}

export async function generateCurationAiContent(
  payload: CurationAiGenerateParams,
): Promise<CurationAiResult> {
  const { data } = await apiClient.post<CurationAiResult>(
    '/articles/curation/generate',
    payload,
    { timeout: CURATION_GENERATE_TIMEOUT_MS },
  );
  return normalizeCurationAiResult(data);
}

export async function getSavedCurationAiContent(): Promise<CurationAiResult | null> {
  const { data } = await apiClient.get<CurationAiResult | null>('/articles/curation/ai-result');
  return data ? normalizeCurationAiResult(data) : null;
}

export async function listCurationAiRuns(limit: number = 12): Promise<CurationAiRunSummary[]> {
  const { data } = await apiClient.get<CurationAiRunSummary[]>('/articles/curation/ai-runs', {
    params: { limit },
  });
  return data;
}

export async function getCurationAiRun(runId: number): Promise<CurationAiResult> {
  const { data } = await apiClient.get<CurationAiResult>(`/articles/curation/ai-runs/${runId}`);
  return normalizeCurationAiResult(data);
}

export async function updateCurationTopicIdea(
  ideaId: number,
  payload: CurationTopicIdeaUpdatePayload,
): Promise<CurationAiResult['topic_ideas'][number] & { run_id: number }> {
  const { data } = await apiClient.patch<CurationAiResult['topic_ideas'][number] & { run_id: number }>(
    `/articles/curation/topic-ideas/${ideaId}`,
    payload,
  );
  return {
    ...normalizeTopicIdea(data),
    run_id: data.run_id,
  };
}

export async function getArticle(id: number): Promise<ArticleDetail> {
  const { data } = await apiClient.get<ArticleDetail>(`/articles/${id}`);
  return data;
}

export async function getArticleTranscript(id: number): Promise<ArticleTranscript> {
  const { data } = await apiClient.get<ArticleTranscript>(`/articles/${id}/transcript`);
  return data;
}

export async function fetchArticleContent(
  id: number,
  options: { force?: boolean } = {},
): Promise<FetchContentResult> {
  const { data } = await apiClient.post<FetchContentResult>(
    `/articles/${id}/fetch-content`,
    { force: options.force ?? true },
  );
  return data;
}

export async function translateArticle(
  id: number,
  targetLang: string = 'zh',
): Promise<TranslationResult> {
  const { data } = await apiClient.post<TranslationResult>(
    `/articles/${id}/translate`,
    { target_lang: targetLang },
  );
  return data;
}

export async function getArticleAnalysis(id: number): Promise<ArticleAnalysisOut | null> {
  const { data } = await apiClient.get<ArticleAnalysisOut | null>(`/articles/${id}/analysis`);
  return data;
}

export async function runArticleAnalysis(
  id: number,
  force: boolean = false,
): Promise<ArticleAnalysisOut> {
  const { data } = await apiClient.post<ArticleAnalysisOut>(
    `/articles/${id}/analyze`,
    { force },
  );
  return data;
}
