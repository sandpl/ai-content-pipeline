import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  batchDeleteSources,
  createSource,
  deleteSource,
  importOpml,
  listGroups,
  listSources,
  toggleSource,
  updateSource,
  type ListSourcesParams,
} from '@/api/sources';
import { fetchSourceById } from '@/api/jobs';
import type { FeedSourceCreate, FeedSourceUpdate } from '@/types/api';

export const sourcesKeys = {
  all: ['sources'] as const,
  list: (p: ListSourcesParams) => ['sources', 'list', p] as const,
  groups: () => ['sources', 'groups'] as const,
};

export function useSources(params: ListSourcesParams = {}) {
  return useQuery({
    queryKey: sourcesKeys.list(params),
    queryFn: () => listSources(params),
    placeholderData: (prev) => prev,
  });
}

export function useGroups() {
  return useQuery({
    queryKey: sourcesKeys.groups(),
    queryFn: listGroups,
  });
}

export function useCreateSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: FeedSourceCreate) => createSource(payload),
    onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKeys.all }),
  });
}

export function useUpdateSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: FeedSourceUpdate }) =>
      updateSource(id, payload),
    onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKeys.all }),
  });
}

export function useDeleteSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => deleteSource(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKeys.all }),
  });
}

export function useToggleSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => toggleSource(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKeys.all }),
  });
}

export function useImportOpml() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => importOpml(file),
    onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKeys.all }),
  });
}

export function useBatchDeleteSources() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: number[]) => batchDeleteSources(ids),
    onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKeys.all }),
  });
}

export function useFetchSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sourceId: number) => fetchSourceById(sourceId),
    onSuccess: () => qc.invalidateQueries({ queryKey: sourcesKeys.all }),
  });
}
