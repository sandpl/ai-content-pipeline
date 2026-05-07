import { apiClient } from './client';
import type { OverviewStats, RssProcessingOverview, TopSource } from '@/types/api';

export async function getOverview(): Promise<OverviewStats> {
  const { data } = await apiClient.get<OverviewStats>('/stats/overview');
  return data;
}

export async function getTopSources(days = 7, limit = 10): Promise<TopSource[]> {
  const { data } = await apiClient.get<TopSource[]>('/stats/top-sources', {
    params: { days, limit },
  });
  return data;
}

export async function getRssProcessing(runId?: number): Promise<RssProcessingOverview> {
  const { data } = await apiClient.get<RssProcessingOverview>('/stats/rss-processing', {
    params: runId ? { run_id: runId } : undefined,
  });
  return data;
}
