import { NavLink } from 'react-router-dom';
import { LayoutDashboard, Rss, Newspaper, Sparkles, Activity, PenTool } from 'lucide-react';
import { cn } from '@/lib/constants';

const items = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/rss-processing', label: 'RSS 采集', icon: Activity, end: false },
  { to: '/curation', label: '聚合内容', icon: Sparkles, end: false },
  { to: '/writer', label: '内容写作', icon: PenTool, end: false },
  { to: '/sources', label: '订阅源', icon: Rss, end: false },
  { to: '/articles', label: '文章', icon: Newspaper, end: false },
];

export default function Sidebar() {
  return (
    <aside className="w-[220px] shrink-0 border-r border-ink/5 dark:border-nightInk/10 flex flex-col bg-paperAlt/40 dark:bg-nightPanel/40">
      <div className="px-5 py-5 flex items-center gap-2">
        <div className="w-8 h-8 rounded-md bg-brick flex items-center justify-center text-paper">
          <Rss className="w-4 h-4" />
        </div>
        <div className="leading-tight">
          <div className="font-serif text-[15px]">Pipeline</div>
          <div className="text-[11px] uppercase tracking-[0.2em] text-ink/50 dark:text-nightInk/50">
            Console
          </div>
        </div>
      </div>
      <div className="hr-dashed mx-5 text-ink dark:text-nightInk" />
      <nav className="p-3 flex flex-col gap-0.5">
        {items.map((it) => {
          const Icon = it.icon;
          return (
            <NavLink
              key={it.to}
              to={it.to}
              end={it.end}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-2.5 px-3 py-2 rounded-md text-sm transition-colors',
                  isActive
                    ? 'bg-brick/10 text-brick font-medium'
                    : 'text-ink/70 dark:text-nightInk/70 hover:bg-ink/5 dark:hover:bg-nightInk/10',
                )
              }
            >
              <Icon className="w-4 h-4" />
              {it.label}
            </NavLink>
          );
        })}
      </nav>
      <div className="mt-auto p-5 text-[11px] text-ink/40 dark:text-nightInk/40 font-mono">
        v0.1.0
      </div>
    </aside>
  );
}
