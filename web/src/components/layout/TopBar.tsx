import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

export default function TopBar() {
  const [dark, setDark] = useState<boolean>(() =>
    document.documentElement.classList.contains('dark'),
  );

  useEffect(() => {
    const root = document.documentElement;
    if (dark) {
      root.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
  }, [dark]);

  return (
    <div className="h-14 px-8 flex items-center justify-between border-b border-ink/5 dark:border-nightInk/10 sticky top-0 z-20 backdrop-blur bg-paper/80 dark:bg-nightBg/80">
      <div className="text-sm text-ink/60 dark:text-nightInk/60 font-mono">
        127.0.0.1 · local admin
      </div>
      <div className="flex items-center gap-2">
        <button className="btn-ghost !h-9 !w-9 !px-0 justify-center" onClick={() => setDark((v) => !v)}>
          {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </div>
    </div>
  );
}
