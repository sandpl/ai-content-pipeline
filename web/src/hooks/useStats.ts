import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { getOverview, getRssProcessing } from '@/api/stats';
import { fetchRss, fetchTranscripts } from '@/api/jobs';

export const statsKeys = {
  overview: ['stats', 'overview'] as const,
  rssProcessing: (runId?: number) => ['stats', 'rss-processing', runId ?? 'latest'] as const,
};

export function useOverview() {
  return useQuery({
    queryKey: statsKeys.overview,
    queryFn: getOverview,
    refetchInterval: 60_000,
  });
}

export function useRssProcessing(runId?: number) {
  return useQuery({
    queryKey: statsKeys.rssProcessing(runId),
    queryFn: () => getRssProcessing(runId),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data?.run) {
        return 30_000;
      }
      if (data.run.status === 'running') {
        return 5_000;
      }
      const stats = data.stats;
      const inFlight =
        stats.total_articles > stats.completed_articles + stats.blocked_articles;
      return inFlight ? 5_000 : 30_000;
    },
  });
}

export function useFetchRss() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fetchRss,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: statsKeys.overview });
      qc.invalidateQueries({ queryKey: ['stats', 'rss-processing'] });
      qc.invalidateQueries({ queryKey: ['articles'] });
      qc.invalidateQueries({ queryKey: ['sources'] });
    },
  });
}

export function useFetchTranscripts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (limit?: number) => fetchTranscripts(limit),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: statsKeys.overview });
      qc.invalidateQueries({ queryKey: ['stats', 'rss-processing'] });
      qc.invalidateQueries({ queryKey: ['articles'] });
    },
  });
}
