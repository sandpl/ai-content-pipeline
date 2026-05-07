import type { ReactNode } from 'react';
import { X } from 'lucide-react';

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
};

export default function Dialog({ open, onClose, title, children, footer, width = 480 }: Props) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-ink/40 dark:bg-black/60 backdrop-blur-[2px] animate-fadeUp"
      onClick={onClose}
    >
      <div
        className="card p-0 flex flex-col max-h-[85vh]"
        style={{ width }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-ink/5 dark:border-nightInk/10">
          <h3 className="font-serif text-lg">{title}</h3>
          <button className="btn-ghost !h-7 !px-2" onClick={onClose}>
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="px-5 py-3 border-t border-ink/5 dark:border-nightInk/10 flex justify-end gap-2">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
