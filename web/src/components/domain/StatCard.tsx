import type { ReactNode } from 'react';

type Props = {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  accent?: 'brick' | 'moss' | 'ink';
};

export default function StatCard({ label, value, hint, accent = 'ink' }: Props) {
  const accentCls =
    accent === 'brick'
      ? 'text-brick'
      : accent === 'moss'
        ? 'text-moss'
        : 'text-ink dark:text-nightInk';
  return (
    <div className="card p-5 flex flex-col gap-1 animate-fadeUp">
      <div className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
        {label}
      </div>
      <div className={`font-serif text-[2.5rem] leading-none ${accentCls}`}>{value}</div>
      {hint && (
        <div className="text-xs text-ink/55 dark:text-nightInk/55 font-mono mt-1">{hint}</div>
      )}
    </div>
  );
}
