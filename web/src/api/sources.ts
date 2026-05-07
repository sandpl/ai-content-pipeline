import { apiClient } from './client';
import type {
  FeedSource,
  FeedSourceCreate,
  FeedSourceUpdate,
  ImportOpmlResult,
  PageResponse,
} from '@/types/api';

export type ListSourcesParams = {
  group?: string;
  active?: boolean;
  q?: string;
  page?: number;
  page_size?: number;
};

export async function listSources(params: ListSourcesParams = {}): Promise<PageResponse<FeedSource>> {
  const { data } = await apiClient.get<PageResponse<FeedSource>>('/sources', { params });
  return data;
}

export async function listGroups(): Promise<string[]> {
  const { data } = await apiClient.get<{ groups: string[] }>('/sources/groups');
  return data.groups;
}

export async function createSource(payload: FeedSourceCreate): Promise<FeedSource> {
  const { data } = await apiClient.post<FeedSource>('/sources', payload);
  return data;
}

export async function updateSource(id: number, payload: FeedSourceUpdate): Promise<FeedSource> {
  const { data } = await apiClient.patch<FeedSource>(`/sources/${id}`, payload);
  return data;
}

export async function deleteSource(id: number): Promise<void> {
  await apiClient.delete(`/sources/${id}`);
}

export async function toggleSource(id: number): Promise<FeedSource> {
  const { data } = await apiClient.post<FeedSource>(`/sources/${id}/toggle`);
  return data;
}

export async function batchDeleteSources(ids: number[]): Promise<{ deleted: number; total: number }> {
  const { data } = await apiClient.post<{ deleted: number; total: number }>('/sources/batch-delete', ids);
  return data;
}

export async function importOpml(file: File): Promise<ImportOpmlResult> {
  const fd = new FormData();
  fd.append('file', file);
  const { data } = await apiClient.post<ImportOpmlResult>('/sources/import-opml', fd, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}
