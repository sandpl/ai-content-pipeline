import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import remarkGfm from 'remark-gfm';
import {
  ArrowRight,
  CheckCircle2,
  CalendarRange,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FolderKanban,
  Hash,
  Heart,
  Layers3,
  LoaderCircle,
  Orbit,
  Sparkles,
} from 'lucide-react';
import StatCard from '@/components/domain/StatCard';
import EmptyState from '@/components/feedback/EmptyState';
import Dialog from '@/components/ui/Dialog';
import Pagination from '@/components/ui/Pagination';
import { generateCurationAiContent, updateCurationTopicIdea } from '@/api/articles';
import { articlesKeys, useArticle, useCurationAiRun, useCurationAiRuns, useCuratedContent } from '@/hooks/useArticles';
import { useToast } from '@/components/ui/Toast';
import { formatDateTime, formatNumber, formatRelative, stripHtml } from '@/lib/format';
import { groupColor } from '@/lib/constants';
import type { Article, CurationAiResult, CurationAiRunSummary } from '@/types/api';

const DAY_PRESETS = [3, 7, 14, 30] as const;
const SCORE_PRESETS = [
  { label: '5+', value: 5 },
  { label: '6+', value: 6 },
  { label: '7+', value: 7 },
  { label: '8+', value: 8 },
] as const;
const CURATION_CONTENT_PAGE_SIZE = 10;
const CURATION_AI_RUN_HISTORY_LIMIT = 12;

function clampInt(value: number, fallback: number, min: number, max: number) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function formatDay(date: string) {
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
  }).format(parsed);
}

function getErrorMessage(error: unknown): string {
  if (!error) return '未知错误';
  if (typeof error === 'string') return error;
  if (Array.isArray(error)) {
    return error.map((item) => getErrorMessage(item)).filter(Boolean).join('；') || '未知错误';
  }
  if (typeof error === 'object') {
    const record = error as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.trim()) return record.message;
    if (record.detail) return getErrorMessage(record.detail);
    if (typeof record.msg === 'string' && record.msg.trim()) return record.msg;
  }
  return '未知错误';
}

function renderIdeaDifficulty(value: number) {
  const safeValue = Math.max(1, Math.min(5, Math.round(value)));
  return `${'★'.repeat(safeValue)}${'☆'.repeat(5 - safeValue)}`;
}

function sanitizeHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/\son\w+="[^"]*"/gi, '')
    .replace(/\son\w+='[^']*'/gi, '')
    .replace(/javascript:/gi, '');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// #region debug-point A:frontend-debug-report
function reportCurationDebug(
  hypothesisId: 'A' | 'B' | 'C' | 'D',
  msg: string,
  data: Record<string, unknown>,
) {
  fetch('http://127.0.0.1:7777/event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId: 'curation-result-missing',
      runId: 'pre-fix',
      hypothesisId,
      location: 'web/src/pages/CurationPage.tsx',
      msg: `[DEBUG] ${msg}`,
      data,
      ts: Date.now(),
    }),
  }).catch(() => {});
}
// #endregion

type UpdatedTopicIdea = CurationAiResult['topic_ideas'][number] & { run_id: number };

function mergeUpdatedIdea(
  result: CurationAiResult | null,
  updatedIdea: UpdatedTopicIdea,
): CurationAiResult | null {
  if (!result || result.run_id !== updatedIdea.run_id) return result;
  return {
    ...result,
    topic_ideas: result.topic_ideas.map((idea) => (idea.id === updatedIdea.id ? updatedIdea : idea)),
  };
}

function toRunSummary(result: CurationAiResult): CurationAiRunSummary {
  return {
    run_id: result.run_id,
    days: result.days,
    min_score: result.min_score,
    article_count: result.article_count,
    favorite_idea_count: result.topic_ideas.filter((idea) => idea.is_favorite).length,
    adopted_idea_count: result.topic_ideas.filter((idea) => idea.is_adopted).length,
    preview_topics: result.topic_ideas.slice(0, 2).map((idea) => idea.title),
    preview_clusters: result.aggregated_analysis.theme_clusters.slice(0, 2).map((cluster) => cluster.name),
    created_at: result.created_at,
    updated_at: result.updated_at,
  };
}

type PaginatedArticleEntry = {
  article: Article;
  date: string;
  dayAvgScore: number | null;
  dayTotalCount: number;
};

type PaginatedDayGroup = {
  date: string;
  avg_score: number | null;
  total_count: number;
  items: Article[];
};

export default function CurationPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const days = clampInt(Number(searchParams.get('days') ?? '7'), 7, 1, 90);
  const minScore = clampInt(Number(searchParams.get('min_score') ?? '5'), 5, 0, 10);
  const [customDays, setCustomDays] = useState(String(days));
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const [selectedRunExpanded, setSelectedRunExpanded] = useState(true);
  const [contentExpanded, setContentExpanded] = useState(true);
  const [contentPage, setContentPage] = useState(1);
  const [contentPageSize, setContentPageSize] = useState(CURATION_CONTENT_PAGE_SIZE);
  const [previewArticleId, setPreviewArticleId] = useState<number | null>(null);
  const toast = useToast();
  const queryClient = useQueryClient();

  useEffect(() => {
    setCustomDays(String(days));
  }, [days]);

  const setParam = (key: string, value: string) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set(key, value);
      return next;
    });
  };

  const applyCustomDays = () => {
    const safeDays = clampInt(Number(customDays), days, 1, 90);
    setParam('days', String(safeDays));
  };

  const params = useMemo(
    () => ({
      days,
      min_score: minScore,
    }),
    [days, minScore],
  );
  const { data, isLoading, error } = useCuratedContent(params);
  const { data: curationRuns = [], isFetching: isCurationRunsFetching } = useCurationAiRuns(
    CURATION_AI_RUN_HISTORY_LIMIT,
  );
  const { data: aiResult, isFetching: isSelectedAiRunFetching } = useCurationAiRun(selectedRunId);
  const errorMessage = getErrorMessage(error);

  const uniqueSourceCount = data?.top_sources.length ?? 0;
  const dayCount = data?.daily_groups.length ?? 0;
  const allArticles = useMemo(() => {
    if (!data) return [];
    return data.daily_groups.flatMap((group) => group.items);
  }, [data]);
  const paginatedArticleEntries = useMemo<PaginatedArticleEntry[]>(() => {
    if (!data) return [];
    return data.daily_groups.flatMap((group) =>
      group.items.map((article) => ({
        article,
        date: group.date,
        dayAvgScore: group.avg_score,
        dayTotalCount: group.count,
      })),
    );
  }, [data]);
  const selectableIds = useMemo(
    () => allArticles.map((article) => article.id),
    [allArticles],
  );
  const selectedArticles = useMemo(
    () => allArticles.filter((article) => selectedIds.includes(article.id)),
    [allArticles, selectedIds],
  );

  useEffect(() => {
    setSelectedIds((prev) => prev.filter((id) => selectableIds.includes(id)));
  }, [selectableIds]);

  useEffect(() => {
    if (curationRuns.length === 0) {
      // #region debug-point C:run-list-empty
      reportCurationDebug('C', 'curation run list empty', {
        selectedRunId,
      });
      // #endregion
      if (selectedRunId !== null) {
        setSelectedRunId(null);
      }
      return;
    }
    if (selectedRunId === null || !curationRuns.some((run) => run.run_id === selectedRunId)) {
      // #region debug-point A:auto-select-run
      reportCurationDebug('A', 'auto select latest run from run list', {
        previousSelectedRunId: selectedRunId,
        nextSelectedRunId: curationRuns[0]?.run_id ?? null,
        runIds: curationRuns.map((run) => run.run_id),
      });
      // #endregion
      setSelectedRunId(curationRuns[0].run_id);
    }
  }, [curationRuns, selectedRunId]);

  useEffect(() => {
    if (!aiResult) return;
    // #region debug-point B:ai-result-loaded
    reportCurationDebug('B', 'selected ai result loaded', {
      selectedRunId,
      resultRunId: aiResult.run_id,
      topicIdeas: aiResult.topic_ideas.length,
      themeClusters: aiResult.aggregated_analysis.theme_clusters.length,
      hasCoverageCheck: Boolean(aiResult.coverage_check),
    });
    // #endregion
    setSelectedIds(aiResult.article_ids);
  }, [aiResult]);

  useEffect(() => {
    // #region debug-point D:view-state
    reportCurationDebug('D', 'view state changed', {
      selectedRunId,
      curationRuns: curationRuns.length,
      hasAiResult: Boolean(aiResult),
      isSelectedAiRunFetching,
      isCurationRunsFetching,
    });
    // #endregion
  }, [selectedRunId, curationRuns.length, aiResult, isSelectedAiRunFetching, isCurationRunsFetching]);

  useEffect(() => {
    setContentPage(1);
  }, [days, minScore]);

  const contentTotalPages = Math.max(
    1,
    Math.ceil(paginatedArticleEntries.length / contentPageSize),
  );

  useEffect(() => {
    setContentPage((prev) => Math.min(prev, contentTotalPages));
  }, [contentTotalPages]);

  const pagedContentGroups = useMemo<PaginatedDayGroup[]>(() => {
    const start = (contentPage - 1) * contentPageSize;
    const currentEntries = paginatedArticleEntries.slice(start, start + contentPageSize);
    const grouped = new Map<string, PaginatedDayGroup>();

    currentEntries.forEach((entry) => {
      const existing = grouped.get(entry.date);
      if (existing) {
        existing.items.push(entry.article);
        return;
      }
      grouped.set(entry.date, {
        date: entry.date,
        avg_score: entry.dayAvgScore,
        total_count: entry.dayTotalCount,
        items: [entry.article],
      });
    });

    return Array.from(grouped.values());
  }, [contentPage, contentPageSize, paginatedArticleEntries]);

  const aiGenerateMu = useMutation({
    mutationFn: () =>
      generateCurationAiContent({
        days,
        min_score: minScore,
        article_ids: selectedIds,
      }),
    onSuccess: (result) => {
      // #region debug-point A:generate-success
      reportCurationDebug('A', 'generate mutation success', {
        runId: result.run_id,
        articleCount: result.article_count,
        topicIdeas: result.topic_ideas.length,
        themeClusters: result.aggregated_analysis.theme_clusters.length,
      });
      // #endregion
      setSelectedIds(result.article_ids);
      setSelectedRunId(result.run_id);
      setSelectedRunExpanded(true);
      queryClient.setQueryData(articlesKeys.curationAiRun(result.run_id), result);
      queryClient.setQueryData(
        articlesKeys.curationAiRuns(CURATION_AI_RUN_HISTORY_LIMIT),
        (current: CurationAiRunSummary[] | undefined) => {
          const summary = toRunSummary(result);
          const merged = [summary, ...(current ?? []).filter((item) => item.run_id !== summary.run_id)];
          return merged.slice(0, CURATION_AI_RUN_HISTORY_LIMIT);
        },
      );
      toast.success(`已完成 ${result.article_count} 篇文章的 AI 聚合分析`);
    },
    onError: (err: Error) => {
      // #region debug-point D:generate-error
      reportCurationDebug('D', 'generate mutation failed', {
        message: err.message,
      });
      // #endregion
      toast.error(`AI 聚合失败：${err.message}`);
    },
  });
  const ideaStatusMu = useMutation({
    mutationFn: ({
      ideaId,
      payload,
    }: {
      ideaId: number;
      payload: { is_favorite?: boolean; is_adopted?: boolean };
    }) => updateCurationTopicIdea(ideaId, payload),
    onSuccess: (updatedIdea, variables) => {
      queryClient.setQueryData(
        articlesKeys.curationAiRun(updatedIdea.run_id),
        (current: CurationAiResult | null | undefined) => mergeUpdatedIdea(current ?? null, updatedIdea),
      );
      void queryClient.invalidateQueries({ queryKey: ['articles', 'curation', 'ai-runs'] });
      const actionLabel =
        variables.payload.is_favorite !== undefined
          ? variables.payload.is_favorite
            ? '已收藏选题'
            : '已取消收藏'
          : variables.payload.is_adopted
            ? '已标记为已采用'
            : '已取消已采用标记';
      toast.success(actionLabel);
    },
    onError: (err: Error) => {
      toast.error(`更新选题状态失败：${err.message}`);
    },
  });

  const toggleSelection = (articleId: number) => {
    setSelectedIds((prev) =>
      prev.includes(articleId)
        ? prev.filter((id) => id !== articleId)
        : [...prev, articleId],
    );
  };

  const selectTopArticles = () => {
    setSelectedIds(data?.top_articles.map((article) => article.id) ?? []);
  };

  const selectAllArticles = () => {
    setSelectedIds(selectableIds);
  };

  const clearSelectedArticles = () => {
    setSelectedIds([]);
  };

  const isArticleSelected = (articleId: number) => selectedIds.includes(articleId);
  const selectedSourceCount = new Set(selectedArticles.map((item) => item.source_id)).size;
  const favoriteIdeaCount = aiResult?.topic_ideas.filter((idea) => idea.is_favorite).length ?? 0;
  const adoptedIdeaCount = aiResult?.topic_ideas.filter((idea) => idea.is_adopted).length ?? 0;
  const selectedRunIndex = curationRuns.findIndex((run) => run.run_id === selectedRunId);
  const hasPrevRun = selectedRunIndex > 0;
  const hasNextRun = selectedRunIndex >= 0 && selectedRunIndex < curationRuns.length - 1;
  const selectedRunArticleMap = useMemo(() => {
    const map = new Map<
      number,
      { title: string; source_name: string | null; overall_score: number | null }
    >();
    allArticles.forEach((article) => {
      map.set(article.id, {
        title: article.title,
        source_name: article.source_name,
        overall_score: article.ai_overall_score,
      });
    });
    if (!aiResult) return map;
    aiResult.aggregated_analysis.theme_clusters.forEach((cluster) => {
      cluster.articles.forEach((article) => {
        map.set(article.id, article);
      });
    });
    aiResult.aggregated_analysis.reusable_material.high_score_references.forEach((article) => {
      if (map.has(article.article_id)) return;
      map.set(article.article_id, {
        title: article.title,
        source_name: null,
        overall_score: article.score,
      });
    });
    return map;
  }, [aiResult, allArticles]);
  const previewableArticleIds = useMemo(
    () => Array.from(new Set([...(aiResult?.article_ids ?? []), ...selectedRunArticleMap.keys()])),
    [aiResult?.article_ids, selectedRunArticleMap],
  );
  const previewableArticleIdSet = useMemo(
    () => new Set(previewableArticleIds),
    [previewableArticleIds],
  );
  const standalonePreviewArticleIds = useMemo(
    () => previewableArticleIds.filter((articleId) => articleId >= 1000),
    [previewableArticleIds],
  );
  const standalonePreviewMatcher = useMemo(() => {
    if (standalonePreviewArticleIds.length === 0) return null;
    const pattern = standalonePreviewArticleIds
      .map((articleId) => escapeRegExp(String(articleId)))
      .sort((left, right) => right.length - left.length)
      .join('|');
    return new RegExp(`\\b(${pattern})\\b`, 'g');
  }, [standalonePreviewArticleIds]);
  const contextualPreviewMatcher = /文章(?:\s*ID)?\s*[:：#]?\s*((?:\d+\s*[，,、/]\s*)*\d+)/gi;
  const { data: previewArticle, isLoading: isPreviewLoading, error: previewArticleError } = useArticle(
    previewArticleId ?? undefined,
    {
      enabled: previewArticleId !== null,
      staleTime: 60 * 1000,
    },
  );

  const openArticlePreview = (articleId: number) => {
    setPreviewArticleId(articleId);
  };

  const renderStandaloneArticleIds = (text: string, keyPrefix: string) => {
    const parts = standalonePreviewMatcher ? text.split(standalonePreviewMatcher) : [text];
    return parts.map((part, index) => {
      const articleId = Number(part);
      if (previewableArticleIdSet.has(articleId) && String(articleId) === part && articleId >= 1000) {
        const article = selectedRunArticleMap.get(articleId);
        return (
          <button
            key={`${keyPrefix}-${part}-${index}`}
            type="button"
            onClick={() => openArticlePreview(articleId)}
            title={article?.title ?? `文章 ${articleId}`}
            className="inline-flex items-center rounded-md bg-brick/10 px-1.5 py-0.5 font-mono text-[0.92em] text-brick underline-offset-2 transition-colors hover:bg-brick/16 hover:text-brick"
          >
            {part}
          </button>
        );
      }
      return <Fragment key={`${keyPrefix}-${part}-${index}`}>{part}</Fragment>;
    });
  };

  const renderPreviewAwareText = (
    text: string,
    className: string,
    mode: 'div' | 'p' = 'div',
  ) => {
    const content: React.ReactNode[] = [];
    let lastIndex = 0;
    let contextualMatchIndex = 0;
    contextualPreviewMatcher.lastIndex = 0;

    for (const match of text.matchAll(contextualPreviewMatcher)) {
      const matchText = match[0];
      const numbersText = match[1];
      const matchIndex = match.index ?? 0;
      const prefixText = text.slice(lastIndex, matchIndex);
      if (prefixText) {
        content.push(...renderStandaloneArticleIds(prefixText, `plain-${contextualMatchIndex}`));
      }

      const numbersStart = matchText.lastIndexOf(numbersText);
      const labelText = numbersStart >= 0 ? matchText.slice(0, numbersStart) : matchText;
      if (labelText) {
        content.push(
          <Fragment key={`label-${contextualMatchIndex}`}>{labelText}</Fragment>,
        );
      }

      numbersText.split(/(\d+)/).forEach((part, numberIndex) => {
        const articleId = Number(part);
        if (articleId > 0 && String(articleId) === part) {
          const article = selectedRunArticleMap.get(articleId);
          content.push(
            <button
              key={`ctx-${contextualMatchIndex}-${part}-${numberIndex}`}
              type="button"
              onClick={() => openArticlePreview(articleId)}
              title={article?.title ?? `文章 ${articleId}`}
              className="inline-flex items-center rounded-md bg-brick/10 px-1.5 py-0.5 font-mono text-[0.92em] text-brick underline-offset-2 transition-colors hover:bg-brick/16 hover:text-brick"
            >
              {part}
            </button>,
          );
          return;
        }
        if (part) {
          content.push(
            <Fragment key={`ctx-text-${contextualMatchIndex}-${numberIndex}`}>{part}</Fragment>,
          );
        }
      });

      lastIndex = matchIndex + matchText.length;
      contextualMatchIndex += 1;
    }

    const trailingText = text.slice(lastIndex);
    if (trailingText) {
      content.push(...renderStandaloneArticleIds(trailingText, 'tail'));
    }

    if (content.length === 0) {
      content.push(...renderStandaloneArticleIds(text, 'full'));
    }

    if (mode === 'p') {
      return <p className={className}>{content}</p>;
    }
    return <div className={className}>{content}</div>;
  };

  const selectRelativeRun = (direction: 'prev' | 'next') => {
    if (selectedRunIndex < 0) return;
    const offset = direction === 'prev' ? -1 : 1;
    const nextRun = curationRuns[selectedRunIndex + offset];
    if (!nextRun) return;
    setSelectedRunId(nextRun.run_id);
    setSelectedRunExpanded(true);
  };

  const handleIdeaStatusUpdate = (
    ideaId: number,
    payload: { is_favorite?: boolean; is_adopted?: boolean },
  ) => {
    ideaStatusMu.mutate({ ideaId, payload });
  };

  const renderSelectableArticleCard = (article: Article) => {
    const color = groupColor(article.source_group);
    const active = isArticleSelected(article.id);
    return (
      <button
        key={article.id}
        type="button"
        onClick={() => toggleSelection(article.id)}
        className={[
          'w-full text-left rounded-2xl border p-4 transition-all',
          active
            ? 'border-brick bg-brick/5 shadow-[0_0_0_1px_rgba(180,91,63,0.15)]'
            : 'border-ink/8 dark:border-nightInk/10 hover:border-brick/30',
        ].join(' ')}
      >
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-ink/50 dark:text-nightInk/50">
            <span
              className="rounded px-1.5 py-0.5"
              style={{ background: color.bg, color: color.fg }}
            >
              {article.source_group ?? '—'}
            </span>
            <span className="truncate">{article.source_name ?? '—'}</span>
            {article.ai_domain && (
              <span className="rounded-full bg-ink/6 dark:bg-nightInk/10 px-2 py-0.5">
                {article.ai_domain}
              </span>
            )}
            <span className="ml-auto rounded bg-brick/10 px-1.5 py-0.5 text-brick">
              ⭐ {article.ai_overall_score?.toFixed(1) ?? '—'}
            </span>
            {active && (
              <span className="inline-flex items-center gap-1 rounded-full bg-brick px-2 py-0.5 text-paper">
                <CheckCircle2 className="h-3 w-3" />
                已选择
              </span>
            )}
          </div>
          <h3 className="font-serif text-lg leading-snug">{article.title}</h3>
          <p className="line-clamp-2 text-sm text-ink/68 dark:text-nightInk/68">
            {article.ai_one_sentence_summary ?? article.summary ?? '暂无摘要'}
          </p>
          {article.ai_tags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {article.ai_tags.slice(0, 5).map((tag) => (
                <span
                  key={tag}
                  className="rounded-full border border-ink/10 dark:border-nightInk/10 px-2 py-0.5 text-[10px] text-ink/55 dark:text-nightInk/55"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>
      </button>
    );
  };

  const renderThemeClusterCard = (
    cluster: CurationAiResult['aggregated_analysis']['theme_clusters'][number],
    index: number,
  ) => (
    <section
      key={`${cluster.name}-${index}`}
      className="rounded-[1.6rem] border border-ink/8 dark:border-nightInk/10 bg-gradient-to-br from-paperAlt/80 to-paper dark:from-nightPanel/60 dark:to-nightPanel/30 p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-[11px] uppercase tracking-[0.18em] text-ink/40 dark:text-nightInk/40">
            Theme Cluster {index + 1}
          </div>
          <h3 className="font-serif text-xl leading-tight">{cluster.name}</h3>
          {renderPreviewAwareText(
            cluster.description,
            'mt-2 text-sm leading-6 text-ink/72 dark:text-nightInk/72',
            'p',
          )}
        </div>
        <div className="rounded-full bg-brick/8 px-2.5 py-1 text-xs text-brick">
          {Math.max(cluster.article_count, cluster.articles.length)} 篇
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {cluster.articles.map((article) => (
          <button
            key={article.id}
            type="button"
            onClick={() => openArticlePreview(article.id)}
            title={article.title}
            className="rounded-full border border-ink/10 dark:border-nightInk/10 px-3 py-1 text-xs text-ink/68 dark:text-nightInk/68 hover:border-brick/30 hover:text-brick"
          >
            #{article.id} {article.title}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <div className="rounded-2xl bg-moss/6 p-4 space-y-2">
          <div className="text-xs uppercase tracking-[0.16em] text-moss">核心共识</div>
          <div className="space-y-2">
            {cluster.core_viewpoints.map((point) => (
              <Fragment key={point}>
                {renderPreviewAwareText(
                  point,
                  'text-sm leading-6 text-ink/78 dark:text-nightInk/78',
                )}
              </Fragment>
            ))}
          </div>
        </div>
        <div className="rounded-2xl bg-brick/6 p-4 space-y-2">
          <div className="text-xs uppercase tracking-[0.16em] text-brick">内部差异</div>
          <div className="space-y-2">
            {cluster.internal_differences.map((point) => (
              <Fragment key={point}>
                {renderPreviewAwareText(
                  point,
                  'text-sm leading-6 text-ink/78 dark:text-nightInk/78',
                )}
              </Fragment>
            ))}
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-ink/8 dark:border-nightInk/10 bg-paper dark:bg-nightPanel p-4 space-y-3">
        <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
          Top Quotes
        </div>
        {cluster.top_quotes.length > 0 ? (
          <div className="space-y-2">
            {cluster.top_quotes.map((quote, quoteIndex) => (
              <div
                key={`${quote.source_article_id}-${quoteIndex}`}
                className="rounded-2xl bg-paperAlt/60 dark:bg-nightPanel/45 px-3 py-3 text-sm leading-6 text-ink/78 dark:text-nightInk/78"
              >
                <div className="font-serif text-base">“{quote.quote}”</div>
                <div className="mt-2 text-xs text-ink/48 dark:text-nightInk/48">
                  <button
                    type="button"
                    onClick={() => openArticlePreview(quote.source_article_id)}
                    className="rounded-full border border-ink/10 px-2 py-0.5 text-[11px] transition-colors hover:border-brick/30 hover:text-brick dark:border-nightInk/10"
                  >
                    来源文章 #{quote.source_article_id}
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-sm text-ink/45 dark:text-nightInk/45">暂无可复用金句</div>
        )}
      </div>
    </section>
  );

  const renderArticleIdChips = (articleIds: number[]) => {
    if (articleIds.length === 0) {
      return <div className="text-sm text-ink/45 dark:text-nightInk/45">暂无文章引用</div>;
    }
    return (
      <div className="flex flex-wrap gap-2">
        {articleIds.map((articleId) => {
          const article = selectedRunArticleMap.get(articleId);
          return (
            <button
              key={articleId}
              type="button"
              onClick={() => openArticlePreview(articleId)}
              title={article?.title ?? `文章 ${articleId}`}
              className="rounded-full border border-ink/10 dark:border-nightInk/10 px-3 py-1 text-xs text-ink/65 dark:text-nightInk/65 hover:border-brick/30 hover:text-brick"
            >
              #{articleId}
            </button>
          );
        })}
      </div>
    );
  };

  const renderCoverageTags = (items: Record<string, number>) => {
    const entries = Object.entries(items);
    if (entries.length === 0) {
      return <div className="text-sm text-ink/45 dark:text-nightInk/45">暂无结果</div>;
    }
    return (
      <div className="flex flex-wrap gap-2">
        {entries.map(([key, value]) => (
          <span
            key={key}
            className="rounded-full border border-ink/10 dark:border-nightInk/10 px-3 py-1 text-xs text-ink/68 dark:text-nightInk/68"
          >
            {key} {value}
          </span>
        ))}
      </div>
    );
  };

  const renderIdeaCard = (
    idea: CurationAiResult['topic_ideas'][number],
    index: number,
  ) => {
    const isUpdatingThisIdea = ideaStatusMu.isPending && ideaStatusMu.variables?.ideaId === idea.id;
    return (
    <section
      key={idea.id}
      className="rounded-[1.6rem] border border-ink/8 dark:border-nightInk/10 bg-paper dark:bg-nightPanel p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="space-y-2">
          <div className="text-[11px] uppercase tracking-[0.18em] text-ink/40 dark:text-nightInk/40">
            Topic Idea {idea.position || index + 1}
          </div>
          <h3 className="font-serif text-[1.35rem] leading-tight">{idea.title}</h3>
          <p className="max-w-2xl text-sm leading-6 text-ink/72 dark:text-nightInk/72">
            {idea.core_message}
          </p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <button
            type="button"
            className={[
              'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors',
              idea.is_favorite
                ? 'border-brick bg-brick text-paper'
                : 'border-ink/10 dark:border-nightInk/10 text-ink/65 dark:text-nightInk/65 hover:border-brick/30 hover:text-brick',
            ].join(' ')}
            disabled={isUpdatingThisIdea}
            onClick={() =>
              handleIdeaStatusUpdate(idea.id, {
                is_favorite: !idea.is_favorite,
              })
            }
          >
            {isUpdatingThisIdea && ideaStatusMu.variables?.payload.is_favorite !== undefined ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Heart className="h-3.5 w-3.5" />
            )}
            {idea.is_favorite ? '已收藏' : '收藏'}
          </button>
          <button
            type="button"
            className={[
              'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors',
              idea.is_adopted
                ? 'border-moss bg-moss text-paper'
                : 'border-ink/10 dark:border-nightInk/10 text-ink/65 dark:text-nightInk/65 hover:border-moss/40 hover:text-moss',
            ].join(' ')}
            disabled={isUpdatingThisIdea}
            onClick={() =>
              handleIdeaStatusUpdate(idea.id, {
                is_adopted: !idea.is_adopted,
              })
            }
          >
            {isUpdatingThisIdea && ideaStatusMu.variables?.payload.is_adopted !== undefined ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CheckCheck className="h-3.5 w-3.5" />
            )}
            {idea.is_adopted ? '已采用' : '标记已采用'}
          </button>
          <span className="rounded-full bg-brick/8 px-2.5 py-1 text-xs text-brick">
            {idea.target_platform}
          </span>
          <span className="rounded-full bg-ink/6 dark:bg-nightInk/10 px-2.5 py-1 text-xs text-ink/68 dark:text-nightInk/68">
            {idea.source_type}
          </span>
          <span className="rounded-full bg-paperAlt dark:bg-nightPanel px-2.5 py-1 text-xs text-ink/68 dark:text-nightInk/68">
            优先级 {idea.priority}
          </span>
          {idea.short_video_friendly && (
            <span className="rounded-full bg-moss/10 px-2.5 py-1 text-xs text-moss">
              适合短视频
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1.05fr_0.95fr]">
        <div className="rounded-2xl bg-ink/4 dark:bg-nightInk/8 p-4 space-y-3">
          <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
            选题来源
          </div>
          <div className="text-sm leading-6 text-ink/82 dark:text-nightInk/82">{idea.source_detail}</div>
          {renderArticleIdChips(idea.related_article_ids)}
        </div>
        <div className="rounded-2xl bg-paperAlt/60 dark:bg-nightPanel/45 p-4 space-y-3">
          <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
            平台判断
          </div>
          <div className="text-sm leading-6 text-ink/82 dark:text-nightInk/82">{idea.platform_reason}</div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1.1fr_0.9fr]">
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
              标题备选
            </div>
            <div className="space-y-2">
              {idea.title_options.map((option, optionIndex) => (
                <div
                  key={`${option.title}-${optionIndex}`}
                  className="rounded-xl border border-ink/8 dark:border-nightInk/10 px-3 py-3 space-y-2"
                >
                  <div className="text-sm text-ink/82 dark:text-nightInk/82">
                    {optionIndex + 1}. {option.title}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-ink/50 dark:text-nightInk/50">
                    <span className="rounded-full bg-brick/8 px-2 py-0.5 text-brick">{option.style}</span>
                    <span>{option.why}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
              内容骨架
            </div>
            <div className="space-y-3">
              <div className="rounded-2xl bg-brick/6 p-4 space-y-2">
                <div className="text-xs uppercase tracking-[0.16em] text-brick">开头钩子</div>
                <div className="text-sm leading-6 text-ink/82 dark:text-nightInk/82">
                  {idea.content_skeleton.opening}
                </div>
              </div>
              {idea.content_skeleton.body.map((item, itemIndex) => (
                <div
                  key={`${item.point}-${itemIndex}`}
                  className="rounded-2xl bg-paperAlt/60 dark:bg-nightPanel/45 px-4 py-3 space-y-2"
                >
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ink/6 text-[11px] dark:bg-nightInk/10">
                      {itemIndex + 1}
                    </span>
                    <div className="text-sm font-medium text-ink/82 dark:text-nightInk/82">
                      {item.point}
                    </div>
                  </div>
                  <div className="text-sm leading-6 text-ink/72 dark:text-nightInk/72">
                    写法：{item.method}
                  </div>
                  <div className="text-xs text-ink/50 dark:text-nightInk/50">
                    素材引用：{item.source_ref}
                  </div>
                </div>
              ))}
              <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                <div className="rounded-2xl bg-moss/6 p-4 space-y-2">
                  <div className="text-xs uppercase tracking-[0.16em] text-moss">高潮点</div>
                  <div className="text-sm leading-6 text-ink/78 dark:text-nightInk/78">
                    {idea.content_skeleton.climax}
                  </div>
                </div>
                <div className="rounded-2xl bg-paperAlt/70 dark:bg-nightPanel/50 p-4 space-y-2">
                  <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                    结尾收法
                  </div>
                  <div className="text-sm leading-6 text-ink/78 dark:text-nightInk/78">
                    {idea.content_skeleton.closing}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-4">
          <div className="rounded-2xl bg-paperAlt/60 dark:bg-nightPanel/45 p-4 space-y-3">
            <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
              写作方式建议
            </div>
            <div className="space-y-2 text-sm leading-6 text-ink/78 dark:text-nightInk/78">
              <div>风格：{idea.suggested_writing_approach.style}</div>
              <div>原因：{idea.suggested_writing_approach.reason}</div>
              <div>目标读者：{idea.suggested_writing_approach.target_audience}</div>
              <div>期待反应：{idea.suggested_writing_approach.desired_reader_reaction}</div>
            </div>
          </div>
          <div className="rounded-2xl bg-brick/6 p-4 space-y-2">
            <div className="text-xs uppercase tracking-[0.16em] text-brick">差异化亮点</div>
            <div className="text-sm leading-6 text-ink/78 dark:text-nightInk/78">{idea.differentiator}</div>
          </div>
          <div className="rounded-2xl bg-moss/6 p-4 space-y-2">
            <div className="text-xs uppercase tracking-[0.16em] text-moss">预期互动点</div>
            <div className="text-sm leading-6 text-ink/78 dark:text-nightInk/78">{idea.engagement_hook}</div>
          </div>
          <div className="rounded-2xl border border-ink/8 dark:border-nightInk/10 p-4 space-y-2">
            <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
              难度评级
            </div>
            <div className="font-mono text-sm text-brick">{renderIdeaDifficulty(idea.difficulty)}</div>
          </div>
          <div className="rounded-2xl border border-ink/8 dark:border-nightInk/10 p-4 space-y-2">
            <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
              优先级判断
            </div>
            <div className="text-sm text-brick">优先级：{idea.priority}</div>
            <div className="text-sm leading-6 text-ink/78 dark:text-nightInk/78">
              {idea.priority_reason}
            </div>
          </div>
        </div>
      </div>
    </section>
    );
  };

  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <div className="inline-flex items-center gap-2 rounded-full border border-brick/20 bg-brick/5 px-3 py-1 text-xs text-brick">
          <Sparkles className="h-3.5 w-3.5" />
          自媒体选题聚合台
        </div>
        <div>
          <h1 className="font-serif text-[2.25rem] leading-tight">聚合内容</h1>
          <p className="text-sm text-ink/55 dark:text-nightInk/55">
            按时间窗口整理评分达标内容，默认只纳入 AI 评分不低于 5 分的候选文章。
          </p>
        </div>
      </header>

      <section className="card p-5 space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="text-xs uppercase tracking-[0.18em] text-ink/45 dark:text-nightInk/45">
            聚合天数
          </div>
          <div className="flex flex-wrap gap-2">
            {DAY_PRESETS.map((value) => {
              const active = days === value;
              return (
                <button
                  key={value}
                  type="button"
                  className={[
                    'h-9 rounded-full px-3 text-sm border transition-colors',
                    active
                      ? 'bg-ink text-paper dark:bg-nightInk dark:text-nightPaper border-transparent'
                      : 'border-ink/12 dark:border-nightInk/12 text-ink/65 dark:text-nightInk/65 hover:border-brick/30 hover:text-brick',
                  ].join(' ')}
                  onClick={() => setParam('days', String(value))}
                >
                  近 {value} 天
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-2 rounded-full border border-ink/10 dark:border-nightInk/10 px-3 py-1.5">
            <CalendarRange className="h-4 w-4 text-ink/45 dark:text-nightInk/45" />
            <input
              className="w-14 bg-transparent text-sm outline-none"
              type="number"
              min={1}
              max={90}
              value={customDays}
              onChange={(e) => setCustomDays(e.target.value)}
              onBlur={applyCustomDays}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
            />
            <span className="text-sm text-ink/55 dark:text-nightInk/55">天</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="text-xs uppercase tracking-[0.18em] text-ink/45 dark:text-nightInk/45">
            最低评分
          </div>
          <div className="flex flex-wrap gap-2">
            {SCORE_PRESETS.map((option) => {
              const active = minScore === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  className={[
                    'h-8 rounded-md px-2.5 text-xs border transition-colors',
                    active
                      ? 'bg-brick text-paper border-transparent'
                      : 'border-ink/12 dark:border-nightInk/12 text-ink/60 dark:text-nightInk/60 hover:border-brick/30 hover:text-brick',
                  ].join(' ')}
                  onClick={() => setParam('min_score', String(option.value))}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <p className="text-sm text-ink/50 dark:text-nightInk/50">
            当前整理区间 {data?.start_date ?? '—'} 至 {data?.end_date ?? '—'}
          </p>
        </div>
      </section>

      {error && (
        <div className="card p-4 text-sm text-brick">
          加载失败：{errorMessage}
        </div>
      )}

      {isLoading ? (
        <div className="py-16 text-center text-ink/50 dark:text-nightInk/50">加载中…</div>
      ) : !data || data.total_articles === 0 ? (
        <EmptyState
          title="当前时间窗口暂无可整理内容"
          hint="可以扩大聚合天数，或等待更多完成 AI 分析且评分达标的文章进入候选池。"
        />
      ) : (
        <>
          <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            <StatCard
              label="候选内容"
              value={formatNumber(data.total_articles)}
              hint={`${data.days} 天内评分 >= ${data.min_score}`}
              accent="brick"
            />
            <StatCard
              label="平均分"
              value={data.avg_score?.toFixed(1) ?? '—'}
              hint="只统计已纳入聚合的内容"
              accent="moss"
            />
            <StatCard
              label="活跃日期"
              value={formatNumber(dayCount)}
              hint="有达标内容产出的自然日"
            />
            <StatCard
              label="活跃来源"
              value={formatNumber(uniqueSourceCount)}
              hint="用于观察近期高价值信息源"
            />
          </section>

          <section className="card p-5 space-y-4">
            <div className="flex flex-wrap items-start gap-4">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-2 text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                  <Orbit className="h-3.5 w-3.5" />
                  AI 聚合模块
                </div>
                <div className="font-serif text-2xl">跨文章聚合分析与选题生成</div>
                <p className="max-w-3xl text-sm text-ink/60 dark:text-nightInk/60">
                  先勾选你要参与聚合的文章，系统会基于这些文章已有的 AI 内容分析结果，
                  先生成跨文章聚合洞察，再继续输出 10 个可执行选题方案。
                </p>
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <button type="button" className="btn-outline !h-8" onClick={selectTopArticles}>
                  选择优先选题
                </button>
                <button type="button" className="btn-outline !h-8" onClick={selectAllArticles}>
                  全选当前候选
                </button>
                <button type="button" className="btn-outline !h-8" onClick={clearSelectedArticles}>
                  清空选择
                </button>
                <button
                  type="button"
                  className="btn-primary !h-9"
                  disabled={selectedIds.length < 2 || aiGenerateMu.isPending}
                  onClick={() => aiGenerateMu.mutate()}
                >
                  {aiGenerateMu.isPending ? (
                    <>
                      <LoaderCircle className="h-4 w-4 animate-spin" />
                      生成中…
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" />
                      生成 AI 聚合结果
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <StatCard
                label="已选文章"
                value={formatNumber(selectedIds.length)}
                hint={selectedIds.length >= 2 ? '满足生成条件' : '至少选择 2 篇'}
                accent={selectedIds.length >= 2 ? 'moss' : 'ink'}
              />
              <StatCard
                label="可选文章"
                value={formatNumber(selectableIds.length)}
                hint="来自当前聚合窗口内评分达标内容"
              />
              <StatCard
                label="已选来源"
                value={formatNumber(selectedSourceCount)}
                hint="跨来源组合通常更容易产出观点嫁接"
                accent="brick"
              />
            </div>

            {selectedArticles.length > 0 && (
              <div className="rounded-2xl border border-ink/8 dark:border-nightInk/10 bg-paperAlt/50 dark:bg-nightPanel/40 p-4 space-y-3">
                <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                  当前已选
                </div>
                <div className="flex flex-wrap gap-2">
                  {selectedArticles.map((article) => (
                    <button
                      key={article.id}
                      type="button"
                      onClick={() => toggleSelection(article.id)}
                      className="rounded-full border border-brick/20 bg-brick/5 px-3 py-1 text-xs text-brick"
                    >
                      {article.title}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {curationRuns.length > 0 && (
              <div className="space-y-5">
                <section className="rounded-2xl border border-moss/15 bg-moss/6 p-4">
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-3 text-sm text-ink/72 dark:text-nightInk/72">
                      <span className="inline-flex items-center gap-2 rounded-full bg-paper dark:bg-nightPanel px-3 py-1 text-xs text-moss">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        已保存 {curationRuns.length} 次 AI 聚合结果
                      </span>
                      {aiResult && (
                        <>
                          <span>当前 Run #{aiResult.run_id}</span>
                          <span>生成于 {formatRelative(aiResult.created_at)}</span>
                          <span>收藏 {favoriteIdeaCount}</span>
                          <span>已采用 {adoptedIdeaCount}</span>
                        </>
                      )}
                      {(isCurationRunsFetching || isSelectedAiRunFetching) && (
                        <span className="inline-flex items-center gap-1 text-xs text-ink/50 dark:text-nightInk/50">
                          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                          同步最新状态中
                        </span>
                      )}
                      <div className="ml-auto flex items-center gap-2">
                        <button
                          type="button"
                          className="btn-outline !h-8 !w-8 !px-0"
                          disabled={!hasPrevRun}
                          onClick={() => selectRelativeRun('prev')}
                          aria-label="上一条聚合结果"
                        >
                          <ChevronLeft className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          className="btn-outline !h-8 !w-8 !px-0"
                          disabled={!hasNextRun}
                          onClick={() => selectRelativeRun('next')}
                          aria-label="下一条聚合结果"
                        >
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <div className="-mx-1 overflow-x-auto pb-1">
                      <div className="flex min-w-max gap-3 px-1">
                        {curationRuns.map((run) => {
                          const active = run.run_id === selectedRunId;
                          return (
                            <button
                              key={run.run_id}
                              type="button"
                              onClick={() => {
                                setSelectedRunId(run.run_id);
                                setSelectedRunExpanded(true);
                              }}
                              className={[
                                'w-[260px] shrink-0 rounded-[1.4rem] border p-4 text-left transition-all',
                                active
                                  ? 'border-brick bg-paper dark:bg-nightPanel shadow-[0_12px_30px_rgba(180,91,63,0.14)]'
                                  : 'border-ink/8 dark:border-nightInk/10 bg-paperAlt/55 dark:bg-nightPanel/40 hover:border-brick/25',
                              ].join(' ')}
                            >
                              <div className="flex items-start gap-3">
                                <div className="space-y-1">
                                  <div className="text-[11px] uppercase tracking-[0.18em] text-ink/45 dark:text-nightInk/45">
                                    AI Run #{run.run_id}
                                  </div>
                                  <div className="font-serif text-lg leading-tight">
                                    近 {run.days} 天 · {run.article_count} 篇
                                  </div>
                                </div>
                                {active && (
                                  <span className="ml-auto rounded-full bg-brick px-2 py-0.5 text-[10px] text-paper">
                                    当前查看
                                  </span>
                                )}
                              </div>
                              <div className="mt-3 flex flex-wrap gap-2 text-xs text-ink/60 dark:text-nightInk/60">
                                <span className="rounded-full bg-ink/5 dark:bg-nightInk/10 px-2.5 py-1">
                                  最低分 {run.min_score}
                                </span>
                                <span className="rounded-full bg-brick/8 px-2.5 py-1 text-brick">
                                  收藏 {run.favorite_idea_count}
                                </span>
                                <span className="rounded-full bg-moss/10 px-2.5 py-1 text-moss">
                                  已采用 {run.adopted_idea_count}
                                </span>
                              </div>
                              {(run.preview_clusters.length > 0 || run.preview_topics.length > 0) && (
                                <div className="mt-3 space-y-2">
                                  {run.preview_clusters.length > 0 && (
                                    <p className="line-clamp-2 text-xs leading-5 text-ink/62 dark:text-nightInk/62">
                                      主题：{run.preview_clusters.join(' / ')}
                                    </p>
                                  )}
                                  {run.preview_topics.length > 0 && (
                                    <p className="line-clamp-2 text-xs leading-5 text-ink/50 dark:text-nightInk/50">
                                      选题：{run.preview_topics.join('；')}
                                    </p>
                                  )}
                                </div>
                              )}
                              <div className="mt-3 text-xs text-ink/45 dark:text-nightInk/45">
                                {formatRelative(run.created_at)}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </section>

                {aiResult && (
                  <>
                    <section className="card p-5 space-y-5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                            Selected Analysis
                          </div>
                          <div className="font-serif text-2xl">已选 AI 聚合结果</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setSelectedRunExpanded((prev) => !prev)}
                          className="inline-flex items-center gap-2 rounded-full border border-ink/10 dark:border-nightInk/10 px-3 py-1.5 text-sm text-ink/65 dark:text-nightInk/65 hover:border-brick/30 hover:text-brick transition-colors"
                        >
                          {selectedRunExpanded ? '折叠详情' : '展开详情'}
                          <ChevronDown
                            className={`h-4 w-4 transition-transform duration-200 ${
                              selectedRunExpanded ? 'rotate-180' : ''
                            }`}
                          />
                        </button>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                        <StatCard
                          label="运行编号"
                          value={`#${aiResult.run_id}`}
                          hint={formatRelative(aiResult.created_at)}
                          accent="brick"
                        />
                        <StatCard
                          label="参与文章"
                          value={formatNumber(aiResult.article_count)}
                          hint={`近 ${aiResult.days} 天 · 最低分 ${aiResult.min_score}`}
                        />
                        <StatCard
                          label="主题簇"
                          value={formatNumber(aiResult.aggregated_analysis.theme_clusters.length)}
                          hint="Stage 1 战场地图骨架"
                          accent="moss"
                        />
                        <StatCard
                          label="时间窗口"
                          value={formatNumber(
                            aiResult.aggregated_analysis.timing_assessment.time_sensitive_topics.length,
                          )}
                          hint={`选题 ${aiResult.topic_ideas.length} · 收藏 ${favoriteIdeaCount}`}
                        />
                      </div>

                      {selectedRunExpanded ? (
                        <div className="space-y-5">
                          <section className="card p-5 space-y-5">
                            <div className="flex items-center justify-between gap-3">
                              <div>
                                <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                                  Stage 1
                                </div>
                                <div className="font-serif text-2xl">跨文章战略地图</div>
                              </div>
                              <span className="rounded-full bg-ink/5 dark:bg-nightInk/10 px-2.5 py-1 text-xs text-ink/55 dark:text-nightInk/55">
                                {aiResult.article_count} 篇
                              </span>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
                              <StatCard
                                label="主题簇"
                                value={formatNumber(aiResult.aggregated_analysis.theme_clusters.length)}
                                hint="地图上的主战场"
                                accent="brick"
                              />
                              <StatCard
                                label="共识观点"
                                value={formatNumber(
                                  aiResult.aggregated_analysis.opinion_spectrum.consensus.length,
                                )}
                                hint="超过半数文章支持"
                                accent="moss"
                              />
                              <StatCard
                                label="争议话题"
                                value={formatNumber(
                                  aiResult.aggregated_analysis.opinion_spectrum.controversy.length,
                                )}
                                hint="天然冲突切口"
                              />
                              <StatCard
                                label="时间窗口"
                                value={formatNumber(
                                  aiResult.aggregated_analysis.timing_assessment.time_sensitive_topics
                                    .length,
                                )}
                                hint="适合马上出手"
                              />
                            </div>

                            <section className="rounded-[1.6rem] border border-ink/8 dark:border-nightInk/10 bg-gradient-to-br from-paperAlt/65 to-paper dark:from-nightPanel/55 dark:to-nightPanel/30 p-5 space-y-5">
                              <div className="flex items-center gap-2">
                                <Layers3 className="h-4 w-4 text-brick" />
                                <div>
                                  <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                                    Module 1
                                  </div>
                                  <div className="font-serif text-xl">主题聚类</div>
                                </div>
                              </div>
                              <div className="grid grid-cols-1 2xl:grid-cols-2 gap-4">
                                {aiResult.aggregated_analysis.theme_clusters.map(renderThemeClusterCard)}
                              </div>
                            </section>

                            <section className="rounded-[1.6rem] border border-ink/8 dark:border-nightInk/10 bg-paper dark:bg-nightPanel p-5 space-y-5">
                              <div className="flex items-center gap-2">
                                <Orbit className="h-4 w-4 text-moss" />
                                <div>
                                  <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                                    Module 2
                                  </div>
                                  <div className="font-serif text-xl">观点频谱</div>
                                </div>
                              </div>

                              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                                <div className="rounded-2xl bg-moss/6 p-4 space-y-3">
                                  <div className="text-xs uppercase tracking-[0.16em] text-moss">
                                    共识区
                                  </div>
                                  {aiResult.aggregated_analysis.opinion_spectrum.consensus.length > 0 ? (
                                    <div className="space-y-3">
                                      {aiResult.aggregated_analysis.opinion_spectrum.consensus.map((item) => (
                                        <div
                                          key={item.viewpoint}
                                          className="rounded-2xl bg-paper dark:bg-nightPanel px-4 py-3 space-y-2"
                                        >
                                          <div className="text-sm leading-6 text-ink/82 dark:text-nightInk/82">
                                            {item.viewpoint}
                                          </div>
                                          <div className="text-xs text-ink/50 dark:text-nightInk/50">
                                            支持文章 {item.supporting_count} 篇
                                          </div>
                                          {renderArticleIdChips(item.supporting_article_ids)}
                                        </div>
                                      ))}
                                    </div>
                                  ) : (
                                    <div className="text-sm text-ink/45 dark:text-nightInk/45">暂无结果</div>
                                  )}
                                </div>

                                <div className="rounded-2xl bg-brick/6 p-4 space-y-3">
                                  <div className="text-xs uppercase tracking-[0.16em] text-brick">
                                    分歧区
                                  </div>
                                  {aiResult.aggregated_analysis.opinion_spectrum.controversy.length > 0 ? (
                                    <div className="space-y-3">
                                      {aiResult.aggregated_analysis.opinion_spectrum.controversy.map((item) => (
                                        <div
                                          key={item.topic}
                                          className="rounded-2xl bg-paper dark:bg-nightPanel px-4 py-3 space-y-3"
                                        >
                                          <div className="font-medium text-ink/82 dark:text-nightInk/82">
                                            {item.topic}
                                          </div>
                                          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                                            <div className="rounded-xl bg-moss/8 px-3 py-3 space-y-2">
                                              <div className="text-xs uppercase tracking-[0.12em] text-moss">
                                                立场 A
                                              </div>
                                              <div className="text-sm leading-6 text-ink/78 dark:text-nightInk/78">
                                                {item.side_a}
                                              </div>
                                              {renderArticleIdChips(item.side_a_article_ids)}
                                            </div>
                                            <div className="rounded-xl bg-brick/8 px-3 py-3 space-y-2">
                                              <div className="text-xs uppercase tracking-[0.12em] text-brick">
                                                立场 B
                                              </div>
                                              <div className="text-sm leading-6 text-ink/78 dark:text-nightInk/78">
                                                {item.side_b}
                                              </div>
                                              {renderArticleIdChips(item.side_b_article_ids)}
                                            </div>
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  ) : (
                                    <div className="text-sm text-ink/45 dark:text-nightInk/45">暂无结果</div>
                                  )}
                                </div>
                              </div>

                              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                                <div className="rounded-2xl border border-ink/8 dark:border-nightInk/10 bg-paperAlt/60 dark:bg-nightPanel/45 p-4 space-y-3">
                                  <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                                    盲区
                                  </div>
                                  {aiResult.aggregated_analysis.opinion_spectrum.blind_spots.length > 0 ? (
                                    <div className="space-y-2">
                                      {aiResult.aggregated_analysis.opinion_spectrum.blind_spots.map((item) => (
                                        <div
                                          key={item}
                                          className="rounded-xl bg-paper dark:bg-nightPanel px-3 py-2 text-sm leading-6 text-ink/78 dark:text-nightInk/78"
                                        >
                                          {item}
                                        </div>
                                      ))}
                                    </div>
                                  ) : (
                                    <div className="text-sm text-ink/45 dark:text-nightInk/45">暂无结果</div>
                                  )}
                                </div>

                                <div className="rounded-2xl border border-ink/8 dark:border-nightInk/10 bg-paperAlt/60 dark:bg-nightPanel/45 p-4 space-y-3">
                                  <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                                    弱信号
                                  </div>
                                  {aiResult.aggregated_analysis.opinion_spectrum.weak_signals.length > 0 ? (
                                    <div className="space-y-3">
                                      {aiResult.aggregated_analysis.opinion_spectrum.weak_signals.map((item) => (
                                        <div
                                          key={item.signal}
                                          className="rounded-2xl bg-paper dark:bg-nightPanel px-4 py-3 space-y-2"
                                        >
                                          <div className="font-medium text-ink/82 dark:text-nightInk/82">
                                            {item.signal}
                                          </div>
                                          <div className="text-sm leading-6 text-ink/72 dark:text-nightInk/72">
                                            {item.why_notable}
                                          </div>
                                          {renderArticleIdChips(item.source_article_ids)}
                                        </div>
                                      ))}
                                    </div>
                                  ) : (
                                    <div className="text-sm text-ink/45 dark:text-nightInk/45">暂无结果</div>
                                  )}
                                </div>
                              </div>
                            </section>

                            <section className="rounded-[1.6rem] border border-ink/8 dark:border-nightInk/10 bg-paper dark:bg-nightPanel p-5 space-y-5">
                              <div className="flex items-center gap-2">
                                <FolderKanban className="h-4 w-4 text-brick" />
                                <div>
                                  <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                                    Module 3
                                  </div>
                                  <div className="font-serif text-xl">受众缺口</div>
                                </div>
                              </div>

                              <div className="rounded-2xl bg-ink/4 dark:bg-nightInk/8 p-4 space-y-2">
                                <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                                  主要覆盖人群
                                </div>
                                <div className="text-sm leading-6 text-ink/82 dark:text-nightInk/82">
                                  {aiResult.aggregated_analysis.audience_gaps.covered_audiences}
                                </div>
                              </div>

                              <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                                <div className="rounded-2xl bg-paperAlt/60 dark:bg-nightPanel/45 p-4 space-y-3">
                                  <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                                    人群缺口
                                  </div>
                                  <div className="space-y-2">
                                    {aiResult.aggregated_analysis.audience_gaps.people_gaps.map((item) => (
                                      <div
                                        key={item}
                                        className="rounded-xl bg-paper dark:bg-nightPanel px-3 py-2 text-sm leading-6 text-ink/78 dark:text-nightInk/78"
                                      >
                                        {item}
                                      </div>
                                    ))}
                                  </div>
                                </div>
                                <div className="rounded-2xl bg-paperAlt/60 dark:bg-nightPanel/45 p-4 space-y-3">
                                  <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                                    场景缺口
                                  </div>
                                  <div className="space-y-2">
                                    {aiResult.aggregated_analysis.audience_gaps.scenario_gaps.map((item) => (
                                      <div
                                        key={item}
                                        className="rounded-xl bg-paper dark:bg-nightPanel px-3 py-2 text-sm leading-6 text-ink/78 dark:text-nightInk/78"
                                      >
                                        {item}
                                      </div>
                                    ))}
                                  </div>
                                </div>
                                <div className="rounded-2xl bg-paperAlt/60 dark:bg-nightPanel/45 p-4 space-y-3">
                                  <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                                    深度缺口
                                  </div>
                                  <div className="space-y-3">
                                    {aiResult.aggregated_analysis.audience_gaps.depth_gaps.map((item) => (
                                      <div
                                        key={item.topic}
                                        className="rounded-xl bg-paper dark:bg-nightPanel px-3 py-3 space-y-2"
                                      >
                                        <div className="font-medium text-ink/82 dark:text-nightInk/82">
                                          {item.topic}
                                        </div>
                                        <div className="text-sm text-ink/68 dark:text-nightInk/68">
                                          现在：{item.current_depth}
                                        </div>
                                        <div className="text-sm text-brick">可深挖：{item.potential_depth}</div>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              </div>
                            </section>

                            <section className="rounded-[1.6rem] border border-ink/8 dark:border-nightInk/10 bg-paper dark:bg-nightPanel p-5 space-y-5">
                              <div className="flex items-center gap-2">
                                <Hash className="h-4 w-4 text-moss" />
                                <div>
                                  <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                                    Module 4
                                  </div>
                                  <div className="font-serif text-xl">可复用素材整理</div>
                                </div>
                              </div>

                              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                                <div className="rounded-2xl bg-brick/6 p-4 space-y-3">
                                  <div className="text-xs uppercase tracking-[0.16em] text-brick">
                                    金句素材库
                                  </div>
                                  {aiResult.aggregated_analysis.reusable_material.golden_quotes.length > 0 ? (
                                    <div className="space-y-3">
                                      {aiResult.aggregated_analysis.reusable_material.golden_quotes.map(
                                        (item, index) => (
                                          <div
                                            key={`${item.source_article_id}-${index}`}
                                            className="rounded-2xl bg-paper dark:bg-nightPanel px-4 py-3 space-y-2"
                                          >
                                            <div className="font-serif text-base leading-7">
                                              “{item.quote}”
                                            </div>
                                            <div className="flex flex-wrap items-center gap-2 text-xs text-ink/50 dark:text-nightInk/50">
                                              <span>来源文章 #{item.source_article_id}</span>
                                              <span className="rounded-full bg-brick/8 px-2 py-0.5 text-brick">
                                                建议用途：{item.potential_use}
                                              </span>
                                            </div>
                                          </div>
                                        ),
                                      )}
                                    </div>
                                  ) : (
                                    <div className="text-sm text-ink/45 dark:text-nightInk/45">暂无结果</div>
                                  )}
                                </div>

                                <div className="rounded-2xl bg-moss/6 p-4 space-y-3">
                                  <div className="text-xs uppercase tracking-[0.16em] text-moss">
                                    高分参考文章
                                  </div>
                                  {aiResult.aggregated_analysis.reusable_material.high_score_references.length > 0 ? (
                                    <div className="space-y-3">
                                      {aiResult.aggregated_analysis.reusable_material.high_score_references.map(
                                        (item) => (
                                          <Link
                                            key={item.article_id}
                                            to={`/articles/${item.article_id}`}
                                            className="block rounded-2xl bg-paper dark:bg-nightPanel px-4 py-3 space-y-2 hover:border-brick/20"
                                          >
                                            <div className="flex items-start gap-3">
                                              <div>
                                                <div className="text-xs text-ink/45 dark:text-nightInk/45">
                                                  文章 #{item.article_id}
                                                </div>
                                                <div className="font-medium text-ink/82 dark:text-nightInk/82">
                                                  {item.title}
                                                </div>
                                              </div>
                                              <span className="ml-auto rounded-full bg-moss/12 px-2.5 py-1 text-xs text-moss">
                                                ⭐ {item.score.toFixed(1)}
                                              </span>
                                            </div>
                                            <div className="text-sm leading-6 text-ink/68 dark:text-nightInk/68">
                                              {item.summary}
                                            </div>
                                            <div className="text-sm leading-6 text-brick">
                                              {item.reference_value}
                                            </div>
                                          </Link>
                                        ),
                                      )}
                                    </div>
                                  ) : (
                                    <div className="text-sm text-ink/45 dark:text-nightInk/45">暂无结果</div>
                                  )}
                                </div>
                              </div>
                            </section>

                            <section className="rounded-[1.6rem] border border-ink/8 dark:border-nightInk/10 bg-paper dark:bg-nightPanel p-5 space-y-5">
                              <div className="flex items-center gap-2">
                                <CalendarRange className="h-4 w-4 text-brick" />
                                <div>
                                  <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                                    Module 5
                                  </div>
                                  <div className="font-serif text-xl">时效性判断</div>
                                </div>
                              </div>

                              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                                <div className="rounded-2xl bg-paperAlt/60 dark:bg-nightPanel/45 p-4 space-y-3">
                                  <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                                    时间分布
                                  </div>
                                  <div className="text-sm leading-6 text-ink/78 dark:text-nightInk/78">
                                    {aiResult.aggregated_analysis.timing_assessment.time_distribution}
                                  </div>
                                  <div className="rounded-xl bg-paper dark:bg-nightPanel px-3 py-3 space-y-2">
                                    <div className="text-xs uppercase tracking-[0.12em] text-ink/45 dark:text-nightInk/45">
                                      底层趋势
                                    </div>
                                    <div className="text-sm leading-6 text-ink/78 dark:text-nightInk/78">
                                      {aiResult.aggregated_analysis.timing_assessment.underlying_trend}
                                    </div>
                                  </div>
                                </div>
                                <div className="rounded-2xl bg-brick/6 p-4 space-y-3">
                                  <div className="flex items-center justify-between gap-3">
                                    <div className="text-xs uppercase tracking-[0.16em] text-brick">
                                      趋势阶段
                                    </div>
                                    <span className="rounded-full bg-brick px-2.5 py-1 text-xs text-paper">
                                      {aiResult.aggregated_analysis.timing_assessment.trend_stage}
                                    </span>
                                  </div>
                                  <div className="text-sm leading-6 text-ink/78 dark:text-nightInk/78">
                                    {aiResult.aggregated_analysis.timing_assessment.stage_evidence}
                                  </div>
                                </div>
                              </div>

                              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                                <div className="rounded-2xl bg-paperAlt/60 dark:bg-nightPanel/45 p-4 space-y-3">
                                  <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                                    时间窗口
                                  </div>
                                  {aiResult.aggregated_analysis.timing_assessment.time_sensitive_topics.length > 0 ? (
                                    <div className="space-y-3">
                                      {aiResult.aggregated_analysis.timing_assessment.time_sensitive_topics.map(
                                        (item) => (
                                          <div
                                            key={item.topic}
                                            className="rounded-2xl bg-paper dark:bg-nightPanel px-4 py-3 space-y-2"
                                          >
                                            <div className="flex items-center gap-2">
                                              <div className="font-medium text-ink/82 dark:text-nightInk/82">
                                                {item.topic}
                                              </div>
                                              <span className="rounded-full bg-brick/8 px-2 py-0.5 text-[11px] text-brick">
                                                紧迫度 {item.urgency}
                                              </span>
                                            </div>
                                            <div className="text-sm leading-6 text-ink/72 dark:text-nightInk/72">
                                              {item.reason}
                                            </div>
                                          </div>
                                        ),
                                      )}
                                    </div>
                                  ) : (
                                    <div className="text-sm text-ink/45 dark:text-nightInk/45">暂无结果</div>
                                  )}
                                </div>

                                <div className="rounded-2xl bg-paperAlt/60 dark:bg-nightPanel/45 p-4 space-y-3">
                                  <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                                    常青话题
                                  </div>
                                  {aiResult.aggregated_analysis.timing_assessment.evergreen_topics.length > 0 ? (
                                    <div className="space-y-2">
                                      {aiResult.aggregated_analysis.timing_assessment.evergreen_topics.map(
                                        (item) => (
                                          <div
                                            key={item}
                                            className="rounded-xl bg-paper dark:bg-nightPanel px-3 py-2 text-sm leading-6 text-ink/78 dark:text-nightInk/78"
                                          >
                                            {item}
                                          </div>
                                        ),
                                      )}
                                    </div>
                                  ) : (
                                    <div className="text-sm text-ink/45 dark:text-nightInk/45">暂无结果</div>
                                  )}
                                </div>
                              </div>
                            </section>
                          </section>

                          <section className="card p-5 space-y-5">
                            <div className="flex items-center justify-between gap-3">
                              <div>
                                <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                                  Stage 2
                                </div>
                                <div className="font-serif text-2xl">可执行选题方案</div>
                              </div>
                              <div className="flex items-center gap-3">
                                <Link
                                  to={`/writer?run_id=${aiResult.run_id}`}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-brick text-paper text-sm font-medium hover:opacity-90 transition-opacity"
                                >
                                  <ArrowRight className="w-3.5 h-3.5" />
                                  开始写作
                                </Link>
                                <Sparkles className="h-4 w-4 text-brick" />
                              </div>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                              <StatCard
                                label="选题数量"
                                value={formatNumber(aiResult.topic_ideas.length)}
                                hint="默认产出 10 个可执行方案"
                                accent="brick"
                              />
                              <StatCard
                                label="来源路径"
                                value={formatNumber(
                                  Object.keys(aiResult.coverage_check.source_type_distribution).length,
                                )}
                                hint="至少覆盖 4 类挖掘路径"
                                accent="moss"
                              />
                              <StatCard
                                label="平台覆盖"
                                value={formatNumber(
                                  Object.keys(aiResult.coverage_check.platform_distribution).length,
                                )}
                                hint="跨平台分发能力"
                              />
                              <StatCard
                                label="短视频题"
                                value={formatNumber(aiResult.coverage_check.short_video_count)}
                                hint={aiResult.coverage_check.style_diversity_check}
                              />
                            </div>
                            <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                              <div className="rounded-2xl bg-paperAlt/60 dark:bg-nightPanel/45 p-4 space-y-3">
                                <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                                  来源路径分布
                                </div>
                                {renderCoverageTags(aiResult.coverage_check.source_type_distribution)}
                              </div>
                              <div className="rounded-2xl bg-paperAlt/60 dark:bg-nightPanel/45 p-4 space-y-3">
                                <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                                  平台分布
                                </div>
                                {renderCoverageTags(aiResult.coverage_check.platform_distribution)}
                              </div>
                              <div className="rounded-2xl bg-paperAlt/60 dark:bg-nightPanel/45 p-4 space-y-3">
                                <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                                  风格自检
                                </div>
                                <div className="text-sm leading-6 text-ink/78 dark:text-nightInk/78">
                                  {aiResult.coverage_check.style_diversity_check}
                                </div>
                              </div>
                            </div>
                            <div className="grid grid-cols-1 2xl:grid-cols-2 gap-4">
                              {aiResult.topic_ideas.map(renderIdeaCard)}
                            </div>
                          </section>
                        </div>
                      ) : (
                      <span className="inline-flex items-center gap-1 text-xs text-ink/50 dark:text-nightInk/50">
                          已选择 Run #{aiResult.run_id}，点击“展开详情”查看完整分析内容
                        </span>
                      )}
                    </section>
                  </>
                )}
              </div>
            )}
          </section>

          <section className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="card p-5 xl:col-span-2 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                    Priority Queue
                  </div>
                  <div className="font-serif text-xl">优先选题</div>
                </div>
                <Layers3 className="h-4 w-4 text-ink/40 dark:text-nightInk/40" />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {data.top_articles.slice(0, 6).map((article) => {
                  const color = groupColor(article.source_group);
                  return (
                    <Link
                      key={article.id}
                      to={`/articles/${article.id}`}
                      className="rounded-2xl border border-ink/8 dark:border-nightInk/10 bg-paperAlt/60 dark:bg-nightPanel/50 p-4 space-y-3 hover:border-brick/30"
                    >
                      <div className="flex items-center gap-2 text-[11px] font-mono text-ink/50 dark:text-nightInk/50">
                        <span
                          className="rounded px-1.5 py-0.5"
                          style={{ background: color.bg, color: color.fg }}
                        >
                          {article.source_group ?? '—'}
                        </span>
                        <span className="truncate">{article.source_name ?? '—'}</span>
                        <span className="ml-auto rounded bg-brick/10 px-1.5 py-0.5 text-brick">
                          ⭐ {article.ai_overall_score?.toFixed(1) ?? '—'}
                        </span>
                      </div>
                      <h3 className="font-serif text-lg leading-snug">{article.title}</h3>
                      <p className="line-clamp-3 text-sm text-ink/68 dark:text-nightInk/68">
                        {article.ai_one_sentence_summary ?? article.summary ?? '暂无摘要'}
                      </p>
                      <div className="flex items-center text-xs text-ink/45 dark:text-nightInk/45">
                        <span>{formatRelative(article.published_at ?? article.fetched_at)}</span>
                        <ArrowRight className="ml-auto h-3.5 w-3.5 text-brick" />
                      </div>
                    </Link>
                  );
                })}
              </div>
            </div>

            <div className="space-y-4">
              <div className="card p-5">
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                      Domains
                    </div>
                    <div className="font-serif text-xl">热门领域</div>
                  </div>
                  <FolderKanban className="h-4 w-4 text-ink/40 dark:text-nightInk/40" />
                </div>
                <ul className="space-y-2">
                  {data.top_domains.map((item) => (
                    <li key={item.name} className="flex items-center gap-3 text-sm">
                      <span className="flex-1 truncate">{item.name}</span>
                      <span className="font-mono text-xs text-ink/50 dark:text-nightInk/50">
                        {item.count} 篇
                      </span>
                      <span className="rounded bg-moss/10 px-1.5 py-0.5 font-mono text-xs text-moss">
                        {item.avg_score?.toFixed(1) ?? '—'}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="card p-5">
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                      Tags
                    </div>
                    <div className="font-serif text-xl">高频标签</div>
                  </div>
                  <Hash className="h-4 w-4 text-ink/40 dark:text-nightInk/40" />
                </div>
                <div className="flex flex-wrap gap-2">
                  {data.top_tags.map((item) => (
                    <span
                      key={item.name}
                      className="rounded-full border border-ink/10 dark:border-nightInk/10 px-2.5 py-1 text-xs text-ink/65 dark:text-nightInk/65"
                    >
                      #{item.name} · {item.count}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </section>

          <section className="grid grid-cols-1 xl:grid-cols-[1.2fr_2fr] gap-4">
            <section className="xl:col-span-3 card p-5 space-y-5">
              <div className="flex flex-wrap items-start gap-4">
                <div className="space-y-1">
                  <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                    High Quality Pool
                  </div>
                  <div className="font-serif text-2xl">高质量内容</div>
                  <p className="text-sm text-ink/58 dark:text-nightInk/58">
                    左侧查看近期高质量来源，右侧按页浏览达标候选内容，避免长列表持续拉长页面。
                  </p>
                </div>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-ink/5 dark:bg-nightInk/10 px-3 py-1 text-xs text-ink/55 dark:text-nightInk/55">
                    {formatNumber(data.total_articles)} 篇候选
                  </span>
                  <button
                    type="button"
                    onClick={() => setContentExpanded((prev) => !prev)}
                    className="inline-flex items-center gap-2 rounded-full border border-ink/10 dark:border-nightInk/10 px-3 py-1.5 text-sm text-ink/65 dark:text-nightInk/65 hover:border-brick/30 hover:text-brick transition-colors"
                  >
                    {contentExpanded ? '折叠内容区' : '展开内容区'}
                    <ChevronDown
                      className={`h-4 w-4 transition-transform duration-200 ${
                        contentExpanded ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                </div>
              </div>

              {contentExpanded && (
                <div className="grid grid-cols-1 xl:grid-cols-[1.2fr_2fr] gap-4">
                  <div className="card p-5">
                    <div className="mb-4 flex items-center justify-between">
                      <div>
                        <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                          Sources
                        </div>
                        <div className="font-serif text-xl">高质量来源</div>
                      </div>
                      <CalendarRange className="h-4 w-4 text-ink/40 dark:text-nightInk/40" />
                    </div>
                    <ul className="space-y-3">
                      {data.top_sources.map((source, index) => {
                        const color = groupColor(source.group_name);
                        return (
                          <li key={`${source.id ?? source.name}-${index}`} className="flex items-center gap-3">
                            <span className="w-5 text-right font-mono text-xs text-ink/40 dark:text-nightInk/40">
                              {index + 1}
                            </span>
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-mono"
                              style={{ background: color.bg, color: color.fg }}
                            >
                              {source.group_name ?? '—'}
                            </span>
                            <span className="flex-1 truncate text-sm">{source.name}</span>
                            <span className="font-mono text-xs text-ink/55 dark:text-nightInk/55">
                              {source.count} 篇
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>

                  <div className="space-y-4">
                    {pagedContentGroups.map((group) => (
                      <section key={group.date} className="card p-5 space-y-4">
                        <div className="flex flex-wrap items-center gap-3">
                          <div>
                            <div className="font-serif text-xl">{formatDay(group.date)}</div>
                            <div className="text-xs text-ink/50 dark:text-nightInk/50">{group.date}</div>
                          </div>
                          <div className="ml-auto flex items-center gap-2 text-xs text-ink/55 dark:text-nightInk/55">
                            <span className="rounded-full bg-ink/5 dark:bg-nightInk/10 px-2.5 py-1">
                              本页 {group.items.length} / 当日 {group.total_count} 篇
                            </span>
                            <span className="rounded-full bg-brick/10 px-2.5 py-1 text-brick">
                              平均分 {group.avg_score?.toFixed(1) ?? '—'}
                            </span>
                          </div>
                        </div>

                        <div className="space-y-3">
                          {group.items.map((article) => {
                            return (
                              <div key={article.id} className="space-y-2">
                                {renderSelectableArticleCard(article)}
                                <div className="flex justify-end">
                                  <Link
                                    to={`/articles/${article.id}`}
                                    className="text-xs text-ink/45 dark:text-nightInk/45 hover:text-brick"
                                  >
                                    查看文章详情
                                  </Link>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    ))}

                    <div className="card px-5 pb-4">
                      <Pagination
                        page={contentPage}
                        totalPages={contentTotalPages}
                        total={paginatedArticleEntries.length}
                        pageSize={contentPageSize}
                        onChange={setContentPage}
                        onPageSizeChange={(size) => {
                          setContentPageSize(size);
                          setContentPage(1);
                        }}
                      />
                    </div>
                  </div>
                </div>
              )}
            </section>
          </section>
        </>
      )}
      <Dialog
        open={previewArticleId !== null}
        onClose={() => setPreviewArticleId(null)}
        title={previewArticle ? previewArticle.title : previewArticleId ? `文章 #${previewArticleId}` : '文章预览'}
        width={960}
        footer={
          previewArticle && (
            <>
              <a
                href={previewArticle.url}
                target="_blank"
                rel="noreferrer"
                className="btn-outline"
              >
                <ExternalLink className="w-4 h-4" />
                原文
              </a>
              <Link to={`/articles/${previewArticle.id}`} className="btn-primary" onClick={() => setPreviewArticleId(null)}>
                进入详情页
              </Link>
            </>
          )
        }
      >
        {isPreviewLoading ? (
          <div className="py-16 text-center text-ink/50 dark:text-nightInk/50">文章加载中…</div>
        ) : previewArticleError ? (
          <div className="rounded-2xl border border-brick/15 bg-brick/5 px-4 py-4 text-sm text-brick">
            文章加载失败：{previewArticleError.message}
          </div>
        ) : previewArticle ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-ink/55 dark:text-nightInk/55">
              <span className="rounded-full bg-brick/10 px-2 py-0.5 text-brick">#{previewArticle.id}</span>
              <span>{previewArticle.source_name ?? '未知来源'}</span>
              <span className="opacity-40">·</span>
              <span>{formatDateTime(previewArticle.published_at ?? previewArticle.fetched_at)}</span>
              <span className="opacity-40">·</span>
              <span>评分 {previewArticle.ai_overall_score?.toFixed(1) ?? '—'}</span>
            </div>

            {previewArticle.summary && (
              <section className="rounded-2xl bg-paperAlt/70 dark:bg-nightPanel/45 px-4 py-4 space-y-2">
                <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                  摘要
                </div>
                <div
                  className="text-sm leading-7 text-ink/80 dark:text-nightInk/80"
                  dangerouslySetInnerHTML={{ __html: sanitizeHtml(previewArticle.summary) }}
                />
              </section>
            )}

            {previewArticle.content ? (
              <section className="space-y-2">
                <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                  正文
                </div>
                <div
                  className="max-h-[60vh] overflow-auto rounded-2xl border border-ink/8 bg-paperAlt/45 px-4 py-4 prose-like text-[15px] leading-[1.85] text-ink/85 dark:border-nightInk/10 dark:bg-nightPanel/45 dark:text-nightInk/85
                             [&_a]:text-brick [&_a]:underline [&_a]:underline-offset-2
                             [&_p]:my-3 [&_img]:my-3 [&_img]:max-w-full [&_img]:rounded-md
                             [&_pre]:overflow-auto [&_pre]:rounded [&_pre]:bg-ink/5 [&_pre]:p-3 [&_pre]:dark:bg-nightInk/10
                             [&_blockquote]:border-l-2 [&_blockquote]:border-brick/40 [&_blockquote]:pl-3"
                >
                  <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw]}>
                    {previewArticle.content}
                  </ReactMarkdown>
                </div>
              </section>
            ) : (
              <section className="rounded-2xl border border-ink/8 dark:border-nightInk/10 px-4 py-4 text-sm leading-7 text-ink/65 dark:text-nightInk/65">
                {previewArticle.translated_text
                  ? previewArticle.translated_text
                  : stripHtml(previewArticle.summary, 99999) || '当前文章还没有可预览的正文缓存，可点击下方详情页继续查看。'}
              </section>
            )}
          </div>
        ) : (
          <div className="py-16 text-center text-ink/50 dark:text-nightInk/50">未选择文章</div>
        )}
      </Dialog>
    </div>
  );
}
