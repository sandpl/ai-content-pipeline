import { Link } from 'react-router-dom';
import { Radio, Newspaper, Clock3, ArrowRight } from 'lucide-react';
import StatCard from '@/components/domain/StatCard';
import TrendMiniChart from '@/components/domain/TrendMiniChart';
import { useOverview } from '@/hooks/useStats';
import { formatNumber, formatRelative } from '@/lib/format';
import { groupColor } from '@/lib/constants';

export default function DashboardPage() {
  const { data, isLoading, error } = useOverview();

  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="font-serif text-[2.25rem] leading-tight">概览</h1>
        <p className="text-sm text-ink/55 dark:text-nightInk/55">
          AI 自媒体内容管线的本机驾驶舱 · 抓取 · 字幕 · 追踪
        </p>
      </header>

      {error && (
        <div className="card p-4 text-sm text-brick">
          加载失败：{(error as { message?: string })?.message ?? '未知错误'}
        </div>
      )}

      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard
          label="活跃源"
          value={isLoading ? '—' : formatNumber(data?.sources_active ?? 0)}
          hint={`共 ${formatNumber(data?.sources_total ?? 0)} 个订阅源`}
          accent="brick"
        />
        <StatCard
          label="文章总数"
          value={isLoading ? '—' : formatNumber(data?.articles_total ?? 0)}
          hint="入库累计"
        />
        <StatCard
          label="有字幕文章"
          value={isLoading ? '—' : formatNumber(data?.articles_with_transcript ?? 0)}
          hint={
            data && data.articles_total > 0
              ? `覆盖率 ${((data.articles_with_transcript / data.articles_total) * 100).toFixed(1)}%`
              : '—'
          }
          accent="moss"
        />
        <StatCard
          label="最近采集"
          value={<span className="text-[1.5rem]">{formatRelative(data?.last_fetched_at)}</span>}
          hint={data?.last_fetched_at ?? '尚未运行'}
        />
      </section>

      <section className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="card p-5 xl:col-span-2 animate-fadeUp">
          <div className="flex items-center justify-between mb-2">
            <div>
              <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                Last 7 Days
              </div>
              <div className="font-serif text-xl">每日新增文章</div>
            </div>
            <Clock3 className="w-4 h-4 text-ink/40 dark:text-nightInk/40" />
          </div>
          <TrendMiniChart data={data?.trend_7d ?? []} />
        </div>

        <div className="card p-5 animate-fadeUp">
          <div className="flex items-center justify-between mb-3">
            <div>
              <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
                Top Sources
              </div>
              <div className="font-serif text-xl">最近 7 天产出</div>
            </div>
            <Radio className="w-4 h-4 text-ink/40 dark:text-nightInk/40" />
          </div>
          <ul className="space-y-2">
            {(data?.top_sources ?? []).map((s, i) => {
              const c = groupColor(s.group_name);
              return (
                <li key={s.id} className="flex items-center gap-3">
                  <span className="w-5 text-right font-mono text-xs text-ink/40 dark:text-nightInk/40">
                    {i + 1}
                  </span>
                  <span
                    className="px-1.5 py-0.5 rounded text-[10px] font-mono"
                    style={{ background: c.bg, color: c.fg }}
                  >
                    {s.group_name ?? '—'}
                  </span>
                  <span className="flex-1 truncate text-sm">{s.name}</span>
                  <span className="font-mono text-xs text-ink/60 dark:text-nightInk/60">
                    {s.count}
                  </span>
                </li>
              );
            })}
            {!isLoading && (data?.top_sources?.length ?? 0) === 0 && (
              <li className="text-sm text-ink/50 dark:text-nightInk/50">暂无数据</li>
            )}
          </ul>
        </div>
      </section>

      <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Link
          to="/sources"
          className="card p-5 flex items-center justify-between hover:border-brick/30"
        >
          <div>
            <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
              Manage
            </div>
            <div className="font-serif text-xl">订阅源</div>
            <p className="text-sm text-ink/55 dark:text-nightInk/55 mt-1">
              新增、分组、启停、批量导入 OPML
            </p>
          </div>
          <ArrowRight className="w-4 h-4 text-brick" />
        </Link>
        <Link
          to="/articles"
          className="card p-5 flex items-center justify-between hover:border-brick/30"
        >
          <div>
            <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
              Browse
            </div>
            <div className="font-serif text-xl">文章</div>
            <p className="text-sm text-ink/55 dark:text-nightInk/55 mt-1">
              近期采集结果、字幕查看与复制
            </p>
          </div>
          <Newspaper className="w-4 h-4 text-ink/50 dark:text-nightInk/50" />
        </Link>
      </section>
    </div>
  );
}
