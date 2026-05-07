import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import type { Article, ArticleDetail, ArticleTranscript } from '@/types/api';
import {
  getCurationAiRun,
  getCuratedContent,
  getSavedCurationAiContent,
  getArticle,
  getArticleTranscript,
  listCurationAiRuns,
  listArticles,
  type CuratedContentParams,
  type ListArticlesParams,
} from '@/api/articles';

export const articlesKeys = {
  all: ['articles'] as const,
  list: (p: ListArticlesParams) => ['articles', 'list', p] as const,
  curation: (p: CuratedContentParams) => ['articles', 'curation', p] as const,
  curationAiResult: () => ['articles', 'curation', 'ai-result'] as const,
  curationAiRuns: (limit: number) => ['articles', 'curation', 'ai-runs', limit] as const,
  curationAiRun: (id: number) => ['articles', 'curation', 'ai-runs', id] as const,
  detail: (id: number) => ['articles', 'detail', id] as const,
  transcript: (id: number) => ['articles', 'transcript', id] as const,
};

export function useArticles(params: ListArticlesParams) {
  return useQuery({
    queryKey: articlesKeys.list(params),
    queryFn: () => listArticles(params),
  });
}

export function useCuratedContent(params: CuratedContentParams) {
  return useQuery({
    queryKey: articlesKeys.curation(params),
    queryFn: () => getCuratedContent(params),
  });
}

export function useSavedCurationAiContent() {
  return useQuery({
    queryKey: articlesKeys.curationAiResult(),
    queryFn: () => getSavedCurationAiContent(),
  });
}

export function useCurationAiRuns(limit: number = 12) {
  return useQuery({
    queryKey: articlesKeys.curationAiRuns(limit),
    queryFn: () => listCurationAiRuns(limit),
  });
}

export function useCurationAiRun(runId: number | null) {
  return useQuery({
    queryKey: runId ? articlesKeys.curationAiRun(runId) : ['articles', 'curation', 'ai-runs', 'none'],
    queryFn: () => getCurationAiRun(runId!),
    enabled: !!runId,
  });
}

export function useArticle(
  id: number | undefined,
  options?: Pick<
    UseQueryOptions<ArticleDetail, Error>,
    'refetchInterval' | 'staleTime' | 'enabled'
  >,
) {
  return useQuery({
    queryKey: id ? articlesKeys.detail(id) : ['articles', 'detail', 'none'],
    queryFn: () => getArticle(id!),
    enabled: options?.enabled ?? !!id,
    staleTime: options?.staleTime,
    refetchInterval: options?.refetchInterval,
  });
}

export function useArticleTranscript(id: number | undefined, enabled = true) {
  return useQuery({
    queryKey: id ? articlesKeys.transcript(id) : ['articles', 'transcript', 'none'],
    queryFn: () => getArticleTranscript(id!),
    enabled: !!id && enabled,
    retry: false,
  });
}
