import { apiClient } from './client';
import type { JobResult } from '@/types/api';

export async function fetchRss(): Promise<JobResult> {
  const { data } = await apiClient.post<JobResult>('/jobs/fetch-rss');
  return data;
}

export async function fetchSourceById(sourceId: number): Promise<JobResult> {
  const { data } = await apiClient.post<JobResult>(`/jobs/fetch-source/${sourceId}`);
  return data;
}

export async function fetchTranscripts(limit?: number): Promise<JobResult> {
  const { data } = await apiClient.post<JobResult>(
    '/jobs/fetch-transcripts',
    null,
    { params: limit ? { limit } : undefined },
  );
  return data;
}
