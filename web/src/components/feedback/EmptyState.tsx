import type { ReactNode } from 'react';
import { Inbox } from 'lucide-react';

type Props = {
  title?: string;
  hint?: string;
  icon?: ReactNode;
  action?: ReactNode;
};

export default function EmptyState({ title = '暂无数据', hint, icon, action }: Props) {
  return (
    <div className="flex flex-col items-center justify-center py-14 text-center">
      <div className="w-12 h-12 rounded-full bg-ink/5 dark:bg-nightInk/10 flex items-center justify-center mb-3 text-ink/40 dark:text-nightInk/40">
        {icon ?? <Inbox className="w-6 h-6" />}
      </div>
      <div className="font-serif text-lg mb-1">{title}</div>
      {hint && <div className="text-sm text-ink/60 dark:text-nightInk/60 max-w-md">{hint}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
