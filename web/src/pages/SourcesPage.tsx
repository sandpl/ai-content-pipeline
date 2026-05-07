import { useMemo, useRef, useState } from 'react';
import { Plus, Upload, Search, Pencil, Trash2, RefreshCw, Subtitles, Library } from 'lucide-react';
import { Link } from 'react-router-dom';
import Dialog from '@/components/ui/Dialog';
import EmptyState from '@/components/feedback/EmptyState';
import Pagination from '@/components/ui/Pagination';
import { useToast } from '@/components/ui/Toast';
import { groupColor } from '@/lib/constants';
import { formatRelative } from '@/lib/format';
import type { FeedSource } from '@/types/api';
import {
  useCreateSource,
  useDeleteSource,
  useBatchDeleteSources,
  useFetchSource,
  useGroups,
  useImportOpml,
  useSources,
  useToggleSource,
  useUpdateSource,
} from '@/hooks/useSources';
import { useFetchTranscripts } from '@/hooks/useStats';

export default function SourcesPage() {
  const [group, setGroup] = useState<string>('all');
  const [status, setStatus] = useState<'all' | 'true' | 'false'>('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<FeedSource | null>(null);
  const [confirming, setConfirming] = useState<FeedSource | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [batchConfirming, setBatchConfirming] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const params = useMemo(
    () => ({
      group: group === 'all' ? undefined : group,
      active: status === 'all' ? undefined : status === 'true',
      q: q.trim() || undefined,
      page,
      page_size: pageSize,
    }),
    [group, status, q, page, pageSize],
  );

  // 筛选条件变化时重置页码
  const setFilter = (fn: () => void) => { fn(); setPage(1); };

  const { data, isLoading } = useSources(params);
  const sources = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const { data: groups } = useGroups();
  const createMut = useCreateSource();
  const updateMut = useUpdateSource();
  const delMut = useDeleteSource();
  const batchDelMut = useBatchDeleteSources();
  const toggleMut = useToggleSource();
  const importMut = useImportOpml();
  const fetchSourceMut = useFetchSource();
  const fetchTranscriptsMut = useFetchTranscripts();

  const allIds = sources.map((s) => s.id);
  const allSelected = allIds.length > 0 && allIds.every((id) => selected.has(id));
  const someSelected = selected.size > 0;

  const toggleSelect = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(allIds));

  const handleImport = async (f: File) => {
    try {
      const r = await importMut.mutateAsync(f);
      toast.success(`OPML 导入：总 ${r.total} / 新增 ${r.inserted} / 已存在 ${r.updated}`);
    } catch (e: unknown) {
      toast.error((e as { message?: string })?.message ?? '导入失败');
    }
  };

  return (
    <div className="space-y-6">
      <header className="flex items-end justify-between flex-wrap gap-4">
        <div>
          <h1 className="font-serif text-[2.25rem] leading-tight">订阅源</h1>
          <p className="text-sm text-ink/55 dark:text-nightInk/55">
            管理 RSS / YouTube / Newsletter 采集源
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".opml,.xml"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) {
                await handleImport(f);
                e.target.value = '';
              }
            }}
          />
          <button className="btn-outline" onClick={() => fileRef.current?.click()}>
            <Upload className="w-4 h-4" />
            导入 OPML
          </button>
          <button className="btn-primary" onClick={() => setCreateOpen(true)}>
            <Plus className="w-4 h-4" />
            新增订阅源
          </button>
        </div>
      </header>

      <div className="card p-4 flex flex-wrap gap-3 items-center">
        <div className="flex items-center gap-2">
          <span className="text-xs text-ink/50 dark:text-nightInk/50 uppercase tracking-widest">
            分组
          </span>
          <select
            className="input !h-8"
            value={group}
            onChange={(e) => setFilter(() => setGroup(e.target.value))}
          >
            <option value="all">全部</option>
            {groups?.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-ink/50 dark:text-nightInk/50 uppercase tracking-widest">
            状态
          </span>
          <select
            className="input !h-8"
            value={status}
            onChange={(e) => setFilter(() => setStatus(e.target.value as typeof status))}
          >
            <option value="all">全部</option>
            <option value="true">启用</option>
            <option value="false">停用</option>
          </select>
        </div>
        <div className="flex items-center gap-2 ml-auto">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-2.5 top-2 text-ink/40 dark:text-nightInk/40 pointer-events-none" />
            <input
              className="input pl-8 w-[240px]"
              placeholder="按名称或 URL 搜索"
              value={q}
              onChange={(e) => setFilter(() => setQ(e.target.value))}
            />
          </div>
        </div>
      </div>

      {/* 批量操作工具栏 */}
      {someSelected && (
        <div className="card px-4 py-3 flex items-center gap-4 bg-brick/5 dark:bg-brick/10 border-brick/20">
          <span className="text-sm text-brick font-medium">已选 {selected.size} 项</span>
          <button
            className="btn-danger !h-8"
            onClick={() => setBatchConfirming(true)}
          >
            <Trash2 className="w-4 h-4" />
            批量删除
          </button>
          <button
            className="btn-ghost !h-8"
            onClick={() => setSelected(new Set())}
          >
            取消选择
          </button>
        </div>
      )}

      <div className="card overflow-hidden">
        {isLoading ? (
          <div className="py-10 text-center text-ink/50 dark:text-nightInk/50">加载中…</div>
        ) : (sources?.length ?? 0) === 0 ? (
          <EmptyState title="没有匹配的订阅源" hint="试试放宽筛选条件，或导入 OPML 批量添加" />
        ) : (
          <table className="table-x">
            <thead>
              <tr>
                <th className="w-10 !pl-4">
                  <input
                    type="checkbox"
                    className="w-4 h-4 cursor-pointer"
                    checked={allSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someSelected && !allSelected;
                    }}
                    onChange={toggleAll}
                  />
                </th>
                <th>名称</th>
                <th>分组</th>
                <th className="w-[22%]">URL</th>
                <th>状态</th>
                <th>最近抓取</th>
                <th>失败</th>
                <th className="text-right pr-4">操作</th>
              </tr>
            </thead>
            <tbody>
              {sources.map((s) => {
                const c = groupColor(s.group_name);
                const isYoutube =
                  s.url.includes('youtube.com') ||
                  s.url.includes('youtu.be') ||
                  s.url.includes('/bilibili/') === false && s.group_name === 'YouTube';
                const fetchingThis =
                  fetchSourceMut.isPending && fetchSourceMut.variables === s.id;
                const transcriptingThis =
                  fetchTranscriptsMut.isPending;
                return (
                  <tr key={s.id} className={selected.has(s.id) ? 'bg-brick/5 dark:bg-brick/10' : ''}>
                    <td className="!pl-4">
                      <input
                        type="checkbox"
                        className="w-4 h-4 cursor-pointer"
                        checked={selected.has(s.id)}
                        onChange={() => toggleSelect(s.id)}
                      />
                    </td>
                    <td className="font-medium">{s.name}</td>
                    <td>
                      {s.group_name ? (
                        <span
                          className="px-2 py-0.5 rounded text-[11px] font-mono"
                          style={{ background: c.bg, color: c.fg }}
                        >
                          {s.group_name}
                        </span>
                      ) : (
                        <span className="text-ink/30 dark:text-nightInk/30">—</span>
                      )}
                    </td>
                    <td className="font-mono text-xs truncate max-w-[280px]">
                      <a
                        href={s.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-ink/70 dark:text-nightInk/70 hover:text-brick"
                      >
                        {s.url}
                      </a>
                    </td>
                    {/* 状态：开关样式 */}
                    <td>
                      <button
                        role="switch"
                        aria-checked={s.is_active}
                        title={s.is_active ? '点击停用' : '点击启用'}
                        onClick={async () => {
                          try {
                            await toggleMut.mutateAsync(s.id);
                            toast.info(`已${s.is_active ? '停用' : '启用'}：${s.name}`);
                          } catch (e: unknown) {
                            toast.error((e as { message?: string })?.message ?? '切换失败');
                          }
                        }}
                        className={[
                          'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent',
                          'transition-colors duration-200 focus:outline-none',
                          s.is_active
                            ? 'bg-moss'
                            : 'bg-ink/20 dark:bg-nightInk/20',
                        ].join(' ')}
                      >
                        <span
                          className={[
                            'pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow',
                            'transform transition-transform duration-200',
                            s.is_active ? 'translate-x-4' : 'translate-x-0',
                          ].join(' ')}
                        />
                      </button>
                    </td>
                    <td className="font-mono text-xs">{formatRelative(s.last_fetched_at)}</td>
                    <td className="font-mono text-xs">
                      {s.fail_count > 0 ? (
                        <span className="text-brick">{s.fail_count}</span>
                      ) : (
                        <span className="text-ink/40 dark:text-nightInk/40">0</span>
                      )}
                    </td>
                    <td className="text-right pr-4">
                      <div className="inline-flex items-center gap-1">
                        {/* 单源采集 */}
                        <button
                          className="btn-ghost !h-7 !px-2"
                          title="立即采集"
                          disabled={fetchingThis}
                          onClick={async () => {
                            try {
                              const r = await fetchSourceMut.mutateAsync(s.id);
                              toast.success(
                                `采集完成：新增 ${r.stats?.inserted ?? 0} 篇`,
                              );
                            } catch (e: unknown) {
                              toast.error((e as { message?: string })?.message ?? '采集失败');
                            }
                          }}
                        >
                          <RefreshCw className={['w-3.5 h-3.5', fetchingThis ? 'animate-spin' : ''].join(' ')} />
                        </button>
                        {/* YouTube 提取字幕 */}
                        {isYoutube && (
                          <button
                            className="btn-ghost !h-7 !px-2"
                            title="提取字幕"
                            disabled={transcriptingThis}
                            onClick={async () => {
                              try {
                                const r = await fetchTranscriptsMut.mutateAsync(undefined);
                                toast.success(
                                  `字幕提取：成功 ${r.stats?.success ?? 0} / 失败 ${r.stats?.failed ?? 0}`,
                                );
                              } catch (e: unknown) {
                                toast.error((e as { message?: string })?.message ?? '字幕提取失败');
                              }
                            }}
                          >
                            <Subtitles className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          className="btn-ghost !h-7 !px-2"
                          title="编辑"
                          onClick={() => setEditing(s)}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          className="btn-danger !h-7 !px-2"
                          title="删除"
                          onClick={() => setConfirming(s)}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                        {/* 查看文章：至少采集成功过一次才显示 */}
                        {s.last_fetched_at && (
                          <Link
                            to={`/articles?source=${s.id}`}
                            className="btn-ghost !h-7 !px-2 inline-flex items-center"
                            title="查看文章"
                          >
                            <Library className="w-3.5 h-3.5" />
                          </Link>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <Pagination page={page} totalPages={totalPages} total={total} pageSize={pageSize} onChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }} />

      {/* 新增弹窗 */}
      <SourceFormDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新增订阅源"
        submitting={createMut.isPending}
        onSubmit={async (form) => {
          try {
            await createMut.mutateAsync(form);
            toast.success(`已新增：${form.name}`);
            setCreateOpen(false);
          } catch (e: unknown) {
            toast.error((e as { message?: string })?.message ?? '新增失败');
          }
        }}
      />

      {/* 编辑弹窗 */}
      <SourceFormDialog
        open={!!editing}
        onClose={() => setEditing(null)}
        title="编辑订阅源"
        initial={editing ?? undefined}
        urlReadonly
        submitting={updateMut.isPending}
        onSubmit={async (form) => {
          if (!editing) return;
          try {
            await updateMut.mutateAsync({
              id: editing.id,
              payload: {
                name: form.name,
                group_name: form.group_name ?? null,
                is_active: form.is_active,
              },
            });
            toast.success('已更新');
            setEditing(null);
          } catch (e: unknown) {
            toast.error((e as { message?: string })?.message ?? '更新失败');
          }
        }}
      />

      {/* 删除二次确认 */}
      <Dialog
        open={!!confirming}
        onClose={() => setConfirming(null)}
        title="确认删除？"
        footer={
          <>
            <button className="btn-ghost" onClick={() => setConfirming(null)}>
              取消
            </button>
            <button
              className="btn-primary !bg-brick"
              disabled={delMut.isPending}
              onClick={async () => {
                if (!confirming) return;
                try {
                  await delMut.mutateAsync(confirming.id);
                  toast.success(`已删除：${confirming.name}`);
                  setConfirming(null);
                } catch (e: unknown) {
                  toast.error((e as { message?: string })?.message ?? '删除失败');
                }
              }}
            >
              删除
            </button>
          </>
        }
      >
        <p className="text-sm">
          将删除订阅源 <b>{confirming?.name}</b> 及其所有文章。该操作不可恢复。
        </p>
      </Dialog>
      {/* 批量删除二次确认 */}
      <Dialog
        open={batchConfirming}
        onClose={() => setBatchConfirming(false)}
        title={`确认批量删除 ${selected.size} 个订阅源？`}
        footer={
          <>
            <button className="btn-ghost" onClick={() => setBatchConfirming(false)}>
              取消
            </button>
            <button
              className="btn-primary !bg-brick"
              disabled={batchDelMut.isPending}
              onClick={async () => {
                try {
                  const r = await batchDelMut.mutateAsync(Array.from(selected));
                  toast.success(`已删除 ${r.deleted} 个订阅源`);
                  setSelected(new Set());
                  setBatchConfirming(false);
                } catch (e: unknown) {
                  toast.error((e as { message?: string })?.message ?? '批量删除失败');
                }
              }}
            >
              {batchDelMut.isPending ? '删除中…' : '确认删除'}
            </button>
          </>
        }
      >
        <p className="text-sm">
          将删除选中的 <b>{selected.size}</b> 个订阅源及其所有文章，该操作不可恢复。
        </p>
      </Dialog>
    </div>
  );
}

function SourceFormDialog({
  open,
  onClose,
  title,
  initial,
  onSubmit,
  submitting,
  urlReadonly,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  initial?: Partial<FeedSource>;
  onSubmit: (form: {
    name: string;
    url: string;
    group_name?: string | null;
    is_active: boolean;
  }) => Promise<void> | void;
  submitting?: boolean;
  urlReadonly?: boolean;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [group, setGroup] = useState(initial?.group_name ?? '');
  const [active, setActive] = useState<boolean>(initial?.is_active ?? true);
  const { data: groups } = useGroups();

  // 每次打开用最新 initial 同步
  const key = `${open}:${initial?.id ?? 'new'}`;
  useMemo(() => {
    if (open) {
      setName(initial?.name ?? '');
      setUrl(initial?.url ?? '');
      setGroup(initial?.group_name ?? '');
      setActive(initial?.is_active ?? true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            取消
          </button>
          <button
            className="btn-primary"
            disabled={submitting || !name.trim() || !url.trim()}
            onClick={() =>
              onSubmit({
                name: name.trim(),
                url: url.trim(),
                group_name: group.trim() || null,
                is_active: active,
              })
            }
          >
            {submitting ? '保存中…' : '保存'}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <label className="block">
          <span className="text-xs text-ink/60 dark:text-nightInk/60">名称</span>
          <input
            className="input w-full mt-1"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="block">
          <span className="text-xs text-ink/60 dark:text-nightInk/60">Feed URL</span>
          <input
            className="input w-full mt-1 font-mono text-xs"
            value={url}
            disabled={urlReadonly}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <label className="block">
          <span className="text-xs text-ink/60 dark:text-nightInk/60">分组（可选）</span>
          <input
            className="input w-full mt-1"
            value={group ?? ''}
            onChange={(e) => setGroup(e.target.value)}
            list="group-list"
            placeholder="选择或输入分组名"
          />
          <datalist id="group-list">
            {groups?.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
        </label>
        <label className="inline-flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={active}
            onChange={(e) => setActive(e.target.checked)}
          />
          启用
        </label>
      </div>
    </Dialog>
  );
}
