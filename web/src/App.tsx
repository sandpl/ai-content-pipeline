import { Routes, Route, Navigate } from 'react-router-dom';
import AppShell from './components/layout/AppShell';
import CurationPage from './pages/CurationPage';
import DashboardPage from './pages/DashboardPage';
import SourcesPage from './pages/SourcesPage';
import ArticlesPage from './pages/ArticlesPage';
import ArticleDetailPage from './pages/ArticleDetailPage';
import RssProcessingPage from './pages/RssProcessingPage';
import WriterPage from './pages/WriterPage';

export default function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/rss-processing" element={<RssProcessingPage />} />
        <Route path="/curation" element={<CurationPage />} />
        <Route path="/writer" element={<WriterPage />} />
        <Route path="/sources" element={<SourcesPage />} />
        <Route path="/articles" element={<ArticlesPage />} />
        <Route path="/articles/:id" element={<ArticleDetailPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
