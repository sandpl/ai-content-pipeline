import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { CheckCircle2, XCircle, Info } from 'lucide-react';
import { cn } from '@/lib/constants';

type Toast = { id: number; kind: 'success' | 'error' | 'info'; msg: string };

type Ctx = {
  push: (kind: Toast['kind'], msg: string) => void;
  success: (msg: string) => void;
  error: (msg: string) => void;
  info: (msg: string) => void;
};

const ToastCtx = createContext<Ctx | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);

  const push = useCallback((kind: Toast['kind'], msg: string) => {
    const id = Date.now() + Math.random();
    setItems((prev) => [...prev, { id, kind, msg }]);
    setTimeout(() => {
      setItems((prev) => prev.filter((t) => t.id !== id));
    }, 3200);
  }, []);

  const ctx = useMemo<Ctx>(
    () => ({
      push,
      success: (m) => push('success', m),
      error: (m) => push('error', m),
      info: (m) => push('info', m),
    }),
    [push],
  );

  return (
    <ToastCtx.Provider value={ctx}>
      {children}
      <div className="fixed bottom-6 right-6 z-50 flex flex-col gap-2 pointer-events-none">
        {items.map((t) => (
          <div
            key={t.id}
            className={cn(
              'pointer-events-auto card px-3.5 py-2.5 flex items-center gap-2 min-w-[240px] max-w-[420px]',
              'animate-fadeUp text-sm',
            )}
          >
            {t.kind === 'success' && <CheckCircle2 className="w-4 h-4 text-moss flex-shrink-0" />}
            {t.kind === 'error' && <XCircle className="w-4 h-4 text-brick flex-shrink-0" />}
            {t.kind === 'info' && <Info className="w-4 h-4 text-ink/60 flex-shrink-0" />}
            <span className="flex-1 break-words">{t.msg}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast(): Ctx {
  const ctx = useContext(ToastCtx);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
