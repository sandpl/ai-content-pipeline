import { Outlet } from 'react-router-dom';
import Sidebar from './Sidebar';
import TopBar from './TopBar';

export default function AppShell() {
  return (
    <div className="flex min-h-screen bg-paper dark:bg-nightBg text-ink dark:text-nightInk">
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0">
        <TopBar />
        <main className="flex-1 px-8 py-7 min-w-0">
          <div className="mx-auto max-w-[1280px]">
            <Outlet />
          </div>
        </main>
        <footer className="px-8 py-3 text-[11px] text-ink/40 dark:text-nightInk/40 font-mono">
          AI Content Pipeline · local console · {new Date().getFullYear()}
        </footer>
      </div>
    </div>
  );
}
