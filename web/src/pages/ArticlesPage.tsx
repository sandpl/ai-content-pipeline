import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Search, Subtitles } from 'lucide-react';
import EmptyState from '@/components/feedback/EmptyState';
import Pagination from '@/components/ui/Pagination';
import { useArticles } from '@/hooks/useArticles';
import { useGroups, useSources } from '@/hooks/useSources';
import { formatRelative, stripHtml } from '@/lib/format';
import { groupColor } from '@/lib/constants';

const SCORE_FILTER_OPTIONS = [
  { label: '全部', value: '' },
  { label: '6+', value: '6' },
  { label: '7+', value: '7' },
  { label: '8+', value: '8' },
  { label: '9+', value: '9' },
] as const;

export default function ArticlesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const pageSize = Number(searchParams.get('page_size') ?? '20');

  const page = Number(searchParams.get('page') ?? '1');
  const sourceId = searchParams.get('source') ?? 'all';
  const group = searchParams.get('group') ?? 'all';
  const hasTranscript = (searchParams.get('transcript') ?? 'all') as 'all' | 'true' | 'false';
  const youtubeKind = (searchParams.get('youtube_kind') ?? 'all') as
    | 'all'
    | 'short'
    | 'video'
    | 'live';
  const days = searchParams.get('days') ?? 'all';
  const minScore = searchParams.get('min_score') ?? '';
  const q = searchParams.get('q') ?? '';
  const [debouncedQ, setDebouncedQ] = useState(q);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const setParam = (key: string, value: string) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value === 'all' || value === '') {
        next.delete(key);
      } else {
        next.set(key, value);
      }
      next.delete('page');
      return next;
    });
  };

  const setPage = (p: number) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('page', String(p));
      return next;
    });
  };

  const setPageSize = (size: number) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('page_size', String(size));
      next.delete('page'); // 切换每页数量时回到第一页
      return next;
    });
  };

  const params = useMemo(
    () => ({
      page,
      page_size: pageSize,
      source_id: sourceId !== 'all' ? Number(sourceId) : undefined,
      group: group !== 'all' ? group : undefined,
      has_transcript:
        hasTranscript === 'all' ? undefined : hasTranscript === 'true' ? true : false,
      youtube_kind: youtubeKind !== 'all' ? youtubeKind : undefined,
      days: days !== 'all' ? Number(days) : undefined,
      min_score: minScore !== '' ? Number(minScore) : undefined,
      q: debouncedQ || undefined,
    }),
    [page, pageSize, sourceId, group, hasTranscript, youtubeKind, days, minScore, debouncedQ],
  );

  const { data, isLoading } = useArticles(params);
  const { data: sourcesData } = useSources({ active: undefined, page_size: 200 });
  const { data: groups } = useGroups();

  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-serif text-[2.25rem] leading-tight">文章</h1>
        <p className="text-sm text-ink/55 dark:text-nightInk/55">
          近期采集的内容 · 点击进入详情查看摘要与字幕
        </p>
      </header>

      <div className="card p-4 flex flex-wrap gap-3 items-center">
        <select
          className="input !h-8"
          value={group}
          onChange={(e) => setParam('group', e.target.value)}
          title="按分组"
        >
          <option value="all">全部分组</option>
          {groups?.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
        <select
          className="input !h-8 max-w-[220px]"
          value={sourceId}
          onChange={(e) => setParam('source', e.target.value)}
          title="按订阅源"
        >
          <option value="all">全部源</option>
          {sourcesData?.items?.map((s) => (
            <option key={s.id} value={String(s.id)}>
              {s.name}
            </option>
          ))}
        </select>
        <select
          className="input !h-8"
          value={hasTranscript}
          onChange={(e) => setParam('transcript', e.target.value)}
          title="字幕"
        >
          <option value="all">字幕·全部</option>
          <option value="true">有字幕</option>
          <option value="false">无字幕</option>
        </select>
        <select
          className="input !h-8"
          value={youtubeKind}
          onChange={(e) => setParam('youtube_kind', e.target.value)}
          title="YouTube 类型"
        >
          <option value="all">YouTube·全部</option>
          <option value="short">只看 Short</option>
          <option value="video">只看 Video</option>
          <option value="live">只看 Live</option>
        </select>
        <select
          className="input !h-8"
          value={days}
          onChange={(e) => setParam('days', e.target.value)}
          title="时间范围"
        >
          <option value="all">不限时间</option>
          <option value="1">近 1 天</option>
          <option value="7">近 7 天</option>
          <option value="30">近 30 天</option>
        </select>
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs text-ink/50 dark:text-nightInk/50 whitespace-nowrap">
            评分筛选
          </span>
          <div className="flex items-center gap-1">
            {SCORE_FILTER_OPTIONS.map((option) => {
              const active = minScore === option.value;
              return (
                <button
                  key={option.label}
                  type="button"
                  className={[
                    'h-8 rounded-md px-2.5 text-xs border transition-colors',
                    active
                      ? 'bg-ink text-paper dark:bg-nightInk dark:text-nightPaper border-transparent'
                      : 'border-ink/12 dark:border-nightInk/12 text-ink/60 dark:text-nightInk/60 hover:border-brick/30 hover:text-brick',
                  ].join(' ')}
                  onClick={() => setParam('min_score', option.value)}
                  aria-pressed={active}
                  title={`只看 ${option.label === '全部' ? '全部评分' : `${option.label} 分以上`} 的文章`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="relative ml-auto">
          <Search className="w-4 h-4 absolute left-2.5 top-2 text-ink/40 dark:text-nightInk/40 pointer-events-none" />
          <input
            className="input pl-8 w-[260px]"
            placeholder="搜索标题（自动防抖）"
            value={q}
            onChange={(e) => setParam('q', e.target.value)}
          />
        </div>
      </div>

      {isLoading ? (
        <div className="py-16 text-center text-ink/50 dark:text-nightInk/50">加载中…</div>
      ) : (data?.items?.length ?? 0) === 0 ? (
        <EmptyState title="没有匹配的文章" hint="可尝试触发一次 RSS 采集或放宽筛选条件" />
      ) : (
        <ul className="space-y-3">
          {data!.items.map((a) => {
            const c = groupColor(a.source_group);
            return (
              <li key={a.id}>
                <Link
                  to={`/articles/${a.id}`}
                  className="card p-5 flex gap-4 items-start hover:border-brick/30"
                >
                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex items-center gap-2 text-[11px] font-mono text-ink/55 dark:text-nightInk/55">
                      <span
                        className="px-1.5 py-0.5 rounded"
                        style={{ background: c.bg, color: c.fg }}
                      >
                        {a.source_group ?? '—'}
                      </span>
                      <span className="truncate">{a.source_name ?? '—'}</span>
                      <span className="opacity-40">·</span>
                      <span>{formatRelative(a.published_at ?? a.fetched_at)}</span>
                      {a.youtube_kind && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full border border-ink/12 dark:border-nightInk/12 text-ink/55 dark:text-nightInk/55 uppercase">
                          {a.youtube_kind === 'short'
                            ? 'Short'
                            : a.youtube_kind === 'live'
                              ? 'Live'
                              : 'Video'}
                        </span>
                      )}
                      {a.has_transcript && (
                        <span className="badge-ok !text-[10px] !py-0">
                          <Subtitles className="w-3 h-3" />
                          {a.transcript_lang ?? 'sub'}
                        </span>
                      )}
                      {a.ai_overall_score != null && (
                        <span className="ml-auto font-mono text-[11px] px-1.5 py-0.5 rounded bg-brick/10 text-brick shrink-0">
                          ⭐ {a.ai_overall_score.toFixed(1)}
                        </span>
                      )}
                    </div>
                    <h3 className="font-serif text-xl leading-snug">{a.title}</h3>
                    {/* AI 一句话总结 */}
                    {a.ai_one_sentence_summary ? (
                      <p className="text-sm text-ink/70 dark:text-nightInk/70 line-clamp-2">
                        {a.ai_one_sentence_summary}
                      </p>
                    ) : a.summary ? (
                      <p className="text-sm text-ink/65 dark:text-nightInk/65 line-clamp-2">
                        {stripHtml(a.summary, 220)}
                      </p>
                    ) : null}
                    {/* AI 标签 */}
                    {a.ai_tags.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {a.ai_domain && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-ink/8 dark:bg-nightInk/8 text-ink/60 dark:text-nightInk/60 font-medium">
                            {a.ai_domain}
                          </span>
                        )}
                        {a.ai_tags.slice(0, 5).map((tag) => (
                          <span
                            key={tag}
                            className="text-[10px] px-1.5 py-0.5 rounded-full border border-ink/12 dark:border-nightInk/12 text-ink/55 dark:text-nightInk/55"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      <Pagination page={page} totalPages={totalPages} total={data?.total ?? 0} pageSize={pageSize} onChange={setPage} onPageSizeChange={setPageSize} />
    </div>
  );
}
