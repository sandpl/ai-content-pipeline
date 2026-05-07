import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Activity,
  BrainCircuit,
  FileSearch,
  LoaderCircle,
  RefreshCw,
  Waves,
} from 'lucide-react';
import EmptyState from '@/components/feedback/EmptyState';
import StatCard from '@/components/domain/StatCard';
import { useToast } from '@/components/ui/Toast';
import { useFetchRss, useRssProcessing } from '@/hooks/useStats';
import { groupColor } from '@/lib/constants';
import { formatDateTime, formatRelative, formatNumber } from '@/lib/format';
import type { RssProcessingArticle, RssProcessingStats } from '@/types/api';

const EMPTY_STATS: RssProcessingStats = {
  total_articles: 0,
  completed_articles: 0,
  blocked_articles: 0,
  content_ready: 0,
  content_pending: 0,
  transcript_required: 0,
  transcript_ready: 0,
  transcript_processing: 0,
  transcript_pending: 0,
  transcript_failed: 0,
  analysis_ready: 0,
  analysis_pending: 0,
};

export default function RssProcessingPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const toast = useToast();
  const fetchRss = useFetchRss();

  const rawRunId = Number(searchParams.get('run_id') ?? '');
  const runId = Number.isFinite(rawRunId) && rawRunId > 0 ? rawRunId : undefined;

  const { data, isLoading, isFetching, error, refetch } = useRssProcessing(runId);
  const run = data?.run ?? null;
  const stats = data?.stats ?? EMPTY_STATS;
  const items = data?.items ?? [];
  const processedSources = run?.processed_sources ?? 0;
  const sourcesTotal = run?.sources_total ?? 0;
  const scanCompletionRate =
    sourcesTotal > 0 ? Math.round((processedSources / sourcesTotal) * 100) : 0;
  const pendingArticles = Math.max(
    stats.total_articles - stats.completed_articles - stats.blocked_articles,
    0,
  );
  const analysisCompletionRate =
    stats.total_articles > 0
      ? Math.round((stats.completed_articles / stats.total_articles) * 100)
      : 0;
  const overallNumerator = run?.status === 'running' ? processedSources : stats.completed_articles;
  const overallDenominator = run?.status === 'running' ? sourcesTotal : stats.total_articles;
  const overallCompletionRate = run?.status === 'running' ? scanCompletionRate : analysisCompletionRate;

  const triggerRss = async () => {
    try {
      const result = await fetchRss.mutateAsync();
      const nextRunId = Number(result.stats.run_id ?? 0);
      if (nextRunId > 0) {
        setSearchParams({ run_id: String(nextRunId) });
      }
      toast.success(
        `RSS 采集完成：扫描 ${result.stats.sources ?? 0} 个源，新增 ${result.stats.inserted ?? 0} 条内容`,
      );
    } catch (e: unknown) {
      toast.error((e as { message?: string })?.message ?? 'RSS 采集失败');
    }
  };

  return (
    <div className="space-y-6">
      <header className="flex items-end justify-between flex-wrap gap-4">
        <div>
          <h1 className="font-serif text-[2.25rem] leading-tight">RSS 采集处理</h1>
          <p className="text-sm text-ink/55 dark:text-nightInk/55">
            统一查看 RSS 采集后的正文补全、转写与 AI 分析进度
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button className="btn-outline" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCw className={['w-4 h-4', isFetching ? 'animate-spin' : ''].join(' ')} />
            刷新状态
          </button>
          <button className="btn-primary" onClick={triggerRss} disabled={fetchRss.isPending}>
            <Waves className={['w-4 h-4', fetchRss.isPending ? 'animate-pulse' : ''].join(' ')} />
            {fetchRss.isPending ? '采集中…' : '采集 RSS'}
          </button>
        </div>
      </header>

      {error && (
        <div className="card p-4 text-sm text-brick">
          加载失败：{(error as { message?: string })?.message ?? '未知错误'}
        </div>
      )}

      {!run && !isLoading ? (
        <div className="card">
          <EmptyState
            title="还没有 RSS 采集记录"
            hint="点击上方“采集 RSS”后，这里会展示最近一次采集的源数量、新增内容以及每篇内容的处理状态。"
            icon={<Activity className="w-6 h-6" />}
            action={
              <button className="btn-primary" onClick={triggerRss} disabled={fetchRss.isPending}>
                {fetchRss.isPending ? '采集中…' : '立即开始'}
              </button>
            }
          />
        </div>
      ) : (
        <>
          <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            <StatCard
              label="扫描订阅源"
              value={isLoading ? '—' : `${formatNumber(processedSources)} / ${formatNumber(sourcesTotal)}`}
              hint={`运行 #${run?.id ?? '—'}`}
              accent="brick"
            />
            <StatCard
              label="新增内容"
              value={isLoading ? '—' : formatNumber(run?.inserted_articles ?? 0)}
              hint={run ? `失败源 ${run.failed_sources}` : '—'}
            />
            <StatCard
              label="AI 已完成"
              value={isLoading ? '—' : formatNumber(stats.completed_articles)}
              hint={stats.total_articles > 0 ? `完成率 ${analysisCompletionRate}%` : '等待内容入库'}
              accent="moss"
            />
            <StatCard
              label="处理中 / 受阻"
              value={isLoading ? '—' : `${formatNumber(pendingArticles)} / ${formatNumber(stats.blocked_articles)}`}
              hint="自动轮询最新处理状态"
            />
          </section>

          <section className="grid grid-cols-1 xl:grid-cols-[1.2fr_0.8fr] gap-4">
            <div className="card p-5 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                    Pipeline Run
                  </div>
                  <div className="font-serif text-xl">最近一次采集运行</div>
                </div>
                <span className={statusChip(run?.status ?? 'idle')}>
                  {run?.status === 'completed' ? '采集完成' : '采集中'}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm">
                <div className="rounded-xl border border-ink/8 dark:border-nightInk/10 p-3">
                  <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                    Started
                  </div>
                  <div className="mt-1 font-mono">{formatDateTime(run?.started_at)}</div>
                </div>
                <div className="rounded-xl border border-ink/8 dark:border-nightInk/10 p-3">
                  <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                    Finished
                  </div>
                  <div className="mt-1 font-mono">{formatDateTime(run?.finished_at)}</div>
                </div>
                <div className="rounded-xl border border-ink/8 dark:border-nightInk/10 p-3">
                  <div className="text-xs uppercase tracking-[0.16em] text-ink/45 dark:text-nightInk/45">
                    Updated
                  </div>
                  <div className="mt-1 font-mono">{formatRelative(run?.updated_at)}</div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-ink/60 dark:text-nightInk/60">整体完成度</span>
                  <span className="font-mono">
                    {overallNumerator}/{overallDenominator}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-ink/8 dark:bg-nightInk/10 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-brick transition-all"
                    style={{ width: `${Math.max(overallCompletionRate, overallDenominator > 0 ? 6 : 0)}%` }}
                  />
                </div>
                <p className="text-xs text-ink/55 dark:text-nightInk/55">
                  {run?.status === 'running'
                    ? '采集中优先展示源扫描进度；采集完成后继续跟踪新增内容的后处理状态。'
                    : '当前页会自动轮询。若仍有内容处于处理中，会持续刷新最新状态。'}
                </p>
              </div>
            </div>

            <div className="card p-5 space-y-3">
              <div>
                <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                  Pipeline Steps
                </div>
                <div className="font-serif text-xl">处理步骤</div>
              </div>
              <StepRow
                icon={<Waves className="w-4 h-4" />}
                title="RSS 采集"
                value={`${formatNumber(processedSources)} / ${formatNumber(sourcesTotal)}`}
                hint={`已扫描源数 · 新增内容 ${formatNumber(run?.inserted_articles ?? 0)}`}
              />
              <StepRow
                icon={<FileSearch className="w-4 h-4" />}
                title="正文与转写"
                value={`${formatNumber(stats.content_ready + stats.transcript_ready)} / ${formatNumber(stats.total_articles + stats.transcript_required)}`}
                hint={`正文就绪 ${stats.content_ready} · 转写就绪 ${stats.transcript_ready}`}
              />
              <StepRow
                icon={<BrainCircuit className="w-4 h-4" />}
                title="AI 分析"
                value={`${formatNumber(stats.analysis_ready)} / ${formatNumber(stats.total_articles)}`}
                hint={`待分析 ${stats.analysis_pending} · 受阻 ${stats.blocked_articles}`}
              />
            </div>
          </section>

          <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <StatusPanel
              title="正文补全"
              accent="brick"
              ready={`${formatNumber(stats.content_ready)} 篇`}
              pending={`${formatNumber(stats.content_pending)} 篇待补全`}
            />
            <StatusPanel
              title="转写状态"
              accent="moss"
              ready={`${formatNumber(stats.transcript_ready)} 篇完成`}
              pending={`${formatNumber(stats.transcript_processing + stats.transcript_pending)} 篇处理中/排队`}
              extra={`${formatNumber(stats.transcript_failed)} 篇受阻`}
            />
            <StatusPanel
              title="AI 分析"
              accent="ink"
              ready={`${formatNumber(stats.analysis_ready)} 篇完成`}
              pending={`${formatNumber(stats.analysis_pending)} 篇待分析`}
            />
          </section>

          <section className="card overflow-hidden">
            <div className="px-5 py-4 border-b border-ink/5 dark:border-nightInk/10 flex items-center justify-between gap-3">
              <div>
                <div className="font-serif text-xl">内容处理明细</div>
                <p className="text-sm text-ink/55 dark:text-nightInk/55">
                  逐条查看当前卡在正文补全、转写还是 AI 分析
                </p>
              </div>
              <div className="text-xs font-mono text-ink/45 dark:text-nightInk/45">
                共 {formatNumber(items.length)} 条
              </div>
            </div>

            {items.length === 0 ? (
              <EmptyState title="本次采集暂无新增内容" hint="本轮 RSS 采集中没有发现新文章，或者新增内容尚未入库。" />
            ) : (
              <div className="overflow-x-auto">
                <table className="table-x">
                  <thead>
                    <tr>
                      <th>内容</th>
                      <th>当前阶段</th>
                      <th>正文</th>
                      <th>转写</th>
                      <th>AI 分析</th>
                      <th className="text-right pr-4">时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => {
                      const colors = groupColor(item.source_group);
                      return (
                        <tr key={item.id}>
                          <td>
                            <div className="min-w-[320px] space-y-1.5 py-0.5">
                              <div className="flex items-center gap-2 text-[11px] font-mono text-ink/55 dark:text-nightInk/55">
                                <span
                                  className="px-1.5 py-0.5 rounded"
                                  style={{ background: colors.bg, color: colors.fg }}
                                >
                                  {item.source_group ?? '—'}
                                </span>
                                <span className="truncate">{item.source_name ?? '未知源'}</span>
                              </div>
                              <Link
                                to={`/articles/${item.id}`}
                                className="font-medium hover:text-brick line-clamp-2"
                              >
                                {item.title}
                              </Link>
                            </div>
                          </td>
                          <td>
                            <span className={statusChip(item.current_stage)}>
                              {item.current_stage === 'transcribing' && (
                                <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                              )}
                              {item.current_stage_label}
                            </span>
                          </td>
                          <td>
                            <StatusBadge status={item.content_status} />
                          </td>
                          <td>
                            <StatusBadge
                              status={item.transcript_status}
                              muted={!item.requires_transcript && item.transcript_status === 'not_required'}
                            />
                          </td>
                          <td>
                            <div className="flex items-center gap-2">
                              <StatusBadge status={item.analysis_status} />
                              {item.ai_overall_score != null && (
                                <span className="text-[11px] px-1.5 py-0.5 rounded bg-brick/10 text-brick font-mono">
                                  {item.ai_overall_score.toFixed(1)}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="text-right pr-4 text-xs font-mono text-ink/50 dark:text-nightInk/50">
                            {formatRelative(item.published_at ?? item.fetched_at)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function StepRow({
  icon,
  title,
  value,
  hint,
}: {
  icon: ReactNode;
  title: string;
  value: string;
  hint: string;
}) {
  return (
    <div className="rounded-xl border border-ink/8 dark:border-nightInk/10 p-3 flex items-start gap-3">
      <div className="w-9 h-9 rounded-xl bg-ink/5 dark:bg-nightInk/10 flex items-center justify-center text-brick">
        {icon}
      </div>
      <div className="min-w-0">
        <div className="text-sm font-medium">{title}</div>
        <div className="font-serif text-xl leading-tight mt-0.5">{value}</div>
        <div className="text-xs text-ink/55 dark:text-nightInk/55 mt-1">{hint}</div>
      </div>
    </div>
  );
}

function StatusPanel({
  title,
  ready,
  pending,
  extra,
  accent,
}: {
  title: string;
  ready: string;
  pending: string;
  extra?: string;
  accent: 'brick' | 'moss' | 'ink';
}) {
  const tone =
    accent === 'brick'
      ? 'text-brick'
      : accent === 'moss'
        ? 'text-moss'
        : 'text-ink dark:text-nightInk';

  return (
    <div className="card p-5 space-y-2">
      <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
        {title}
      </div>
      <div className={`font-serif text-2xl ${tone}`}>{ready}</div>
      <div className="text-sm text-ink/60 dark:text-nightInk/60">{pending}</div>
      {extra && <div className="text-xs text-brick">{extra}</div>}
    </div>
  );
}

function StatusBadge({
  status,
  muted,
}: {
  status: RssProcessingArticle['content_status'] | RssProcessingArticle['transcript_status'] | RssProcessingArticle['analysis_status'];
  muted?: boolean;
}) {
  const label = statusLabel(status);
  return (
    <span
      className={[
        'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium',
        muted ? 'border-ink/10 text-ink/35 dark:border-nightInk/10 dark:text-nightInk/35' : statusTone(status),
      ].join(' ')}
    >
      {label}
    </span>
  );
}

function statusLabel(status: string): string {
  switch (status) {
    case 'ready':
      return '已完成';
    case 'processing':
      return '处理中';
    case 'pending':
    case 'idle':
    case 'queued':
      return '待处理';
    case 'failed':
      return '失败';
    case 'unavailable':
      return '不可用';
    case 'unsupported':
      return '不支持';
    case 'not_required':
      return '不需要';
    case 'completed':
      return '已完成';
    case 'fetching_content':
      return '补全文中';
    case 'transcribing':
      return '转写中';
    case 'analyzing':
      return '分析中';
    case 'blocked':
      return '受阻';
    default:
      return status;
  }
}

function statusTone(status: string): string {
  switch (status) {
    case 'ready':
    case 'completed':
      return 'border-moss/20 bg-moss/10 text-moss';
    case 'processing':
    case 'transcribing':
    case 'analyzing':
      return 'border-brick/20 bg-brick/10 text-brick';
    case 'failed':
    case 'unavailable':
    case 'unsupported':
    case 'blocked':
      return 'border-red-200 bg-red-50 text-red-700 dark:border-red-400/20 dark:bg-red-500/10 dark:text-red-300';
    case 'pending':
    case 'idle':
    case 'queued':
    case 'fetching_content':
      return 'border-ink/10 bg-ink/5 text-ink/65 dark:border-nightInk/10 dark:bg-nightInk/8 dark:text-nightInk/65';
    case 'not_required':
      return 'border-ink/10 bg-transparent text-ink/40 dark:border-nightInk/10 dark:text-nightInk/40';
    default:
      return 'border-ink/10 bg-ink/5 text-ink/65 dark:border-nightInk/10 dark:bg-nightInk/8 dark:text-nightInk/65';
  }
}

function statusChip(status: string): string {
  return [
    'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium',
    statusTone(status),
  ].join(' ');
}
