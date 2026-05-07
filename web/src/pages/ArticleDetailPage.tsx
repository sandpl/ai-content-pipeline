import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import {
  ArrowLeft,
  ExternalLink,
  Copy,
  Subtitles,
  ChevronDown,
  Globe,
  Download,
  Sparkles,
  RefreshCw,
  TrendingUp,
  Zap,
  Lightbulb,
  Brain,
} from 'lucide-react';
import { fetchArticleContent, getArticleAnalysis, runArticleAnalysis, translateArticle } from '@/api/articles';
import type { ArticleAnalysisOut } from '@/api/articles';
import { useArticle, useArticleTranscript, articlesKeys } from '@/hooks/useArticles';
import { useToast } from '@/components/ui/Toast';
import { formatDateTime, stripHtml } from '@/lib/format';
import { groupColor } from '@/lib/constants';

function sanitizeHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/\son\w+="[^"]*"/gi, '')
    .replace(/\son\w+='[^']*'/gi, '')
    .replace(/javascript:/gi, '');
}

function isYoutubePlaceholderContent(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) return false;
  return normalized.length <= 200 && normalized.includes('概要 プレスルーム 著作権');
}

function ScoreBar({ label, score }: { label: string; score: number | null }) {
  const pct = score != null ? Math.round((score / 10) * 100) : 0;
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-xs">
        <span className="text-ink/70 dark:text-nightInk/70">{label}</span>
        <span className="font-mono text-ink dark:text-nightInk">{score?.toFixed(1) ?? '—'}</span>
      </div>
      <div className="h-1.5 rounded-full bg-ink/10 dark:bg-nightInk/10 overflow-hidden">
        <div
          className="h-full rounded-full bg-brick transition-all duration-500"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function SectionToggle({
  title,
  expanded,
  onToggle,
}: {
  title: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="w-full flex items-center justify-between gap-3 text-left"
    >
      <h2 className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
        {title}
      </h2>
      <span className="inline-flex items-center gap-1 text-[11px] text-ink/45 dark:text-nightInk/45">
        {expanded ? '收起' : '展开'}
        <ChevronDown
          className={`w-4 h-4 transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`}
        />
      </span>
    </button>
  );
}

export default function ArticleDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const articleId = id ? Number(id) : undefined;
  const { data: article, isLoading, error } = useArticle(articleId, {
    refetchInterval: (query) =>
      query.state.data?.transcript_status === 'processing' ? 3000 : false,
  });
  const [ytPlaying, setYtPlaying] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const [showTranscript, setShowTranscript] = useState(true);
  const [subQ, setSubQ] = useState('');
  const [bodyExpanded, setBodyExpanded] = useState(true);
  const [summaryExpanded, setSummaryExpanded] = useState(true);

  const {
    data: transcript,
    isLoading: trLoading,
    error: trError,
  } = useArticleTranscript(articleId, !!article?.has_transcript);

  // AI 分析
  const analysisKey = ['article-analysis', articleId];
  const { data: analysis, isLoading: analysisLoading } = useQuery<ArticleAnalysisOut | null>({
    queryKey: analysisKey,
    queryFn: () => getArticleAnalysis(articleId!),
    enabled: !!articleId,
    staleTime: 5 * 60 * 1000,
  });

  const analyzeMu = useMutation({
    mutationFn: (force: boolean) => runArticleAnalysis(articleId!, force),
    onSuccess: () => {
      toast.success('AI 分析完成');
      qc.invalidateQueries({ queryKey: analysisKey });
    },
    onError: (err: Error) => toast.error(`分析失败：${err.message}`),
  });

  const content = (article?.content ?? '').trim();
  const summary = (article?.summary ?? '').trim();
  const ytMatch = article?.url.match(
    /(?:youtube\.com\/watch\?v=|youtube\.com\/shorts\/|youtu\.be\/)([A-Za-z0-9_-]{11})/
  );
  const isYouTubeArticle = Boolean(ytMatch);
  const isPodcastArticle = Boolean(article?.audio_url);
  const isTranscriptProcessing = article?.transcript_status === 'processing';
  const shouldUseTranscriptAsBody = Boolean(
    article?.has_transcript &&
    transcript?.text?.trim() &&
    (
      (isYouTubeArticle && (!content || isYoutubePlaceholderContent(content))) ||
      (isPodcastArticle && !content)
    )
  );
  const bodyContent = shouldUseTranscriptAsBody ? (transcript?.text ?? '').trim() : content;
  const bodyHeading = shouldUseTranscriptAsBody
    ? (isPodcastArticle ? '转写全文' : '字幕')
    : '正文';
  const hasBodyContent = bodyContent.length > 0;
  const hasSummary = summary.length > 0;
  const showSummaryToo = hasSummary && (!hasBodyContent || summary !== bodyContent);
  const onlyTinySummary = !hasBodyContent && hasSummary && stripHtml(summary, 99999).length < 60;

  const fetchContentMu = useMutation({
    mutationFn: () => fetchArticleContent(articleId!, { force: true }),
    onSuccess: (res) => {
      if (res.processing || res.status === 'processing') {
        toast.info(isPodcastArticle ? '已开始补充转写，正在处理中' : '已开始补充字幕，正在处理中');
      } else if (res.fetched) {
        toast.success(res.method === 'transcript' ? '字幕/转写已补全并回填正文' : '正文已补全');
      } else if (res.method === 'cache') {
        toast.info('已有正文缓存，跳过抓取');
      } else if (res.method === 'transcript_unavailable') {
        toast.info(isPodcastArticle ? '暂未获取到播客转写结果' : '暂未获取到可用字幕');
      } else if (res.method === 'unsupported') {
        toast.info('当前文章类型暂不支持自动补正文');
      } else {
        toast.error('正文抓取失败，请稍后重试');
      }
      qc.invalidateQueries({ queryKey: articlesKeys.detail(articleId!) });
      qc.invalidateQueries({ queryKey: articlesKeys.transcript(articleId!) });
    },
    onError: (err: Error) => {
      toast.error(`抓取失败：${err.message}`);
    },
  });
  const transcriptActionLabel = fetchContentMu.isPending || isTranscriptProcessing
    ? (isPodcastArticle ? '补充转写中…' : isYouTubeArticle ? '补充字幕中…' : '抓取中…')
    : isPodcastArticle
      ? '补充转写'
      : isYouTubeArticle
        ? '补充字幕'
        : hasBodyContent
          ? '重新抓取'
          : '补充正文';

  const translateMu = useMutation({
    mutationFn: (targetLang: string) => translateArticle(articleId!, targetLang),
    onSuccess: () => {
      toast.success('翻译完成');
      qc.invalidateQueries({ queryKey: articlesKeys.detail(articleId!) });
    },
    onError: (err: Error) => {
      toast.error(`翻译失败：${err.message}`);
    },
  });

  const highlighted = useMemo(() => {
    if (!transcript?.text) return '';
    if (!subQ.trim()) return transcript.text;
    const safe = subQ.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return transcript.text.replace(
      new RegExp(safe, 'gi'),
      (m) => `__MARK__${m}__ENDMARK__`,
    );
  }, [transcript?.text, subQ]);

  if (isLoading) {
    return <div className="py-16 text-center text-ink/50 dark:text-nightInk/50">加载中…</div>;
  }
  if (error || !article) {
    return (
      <div className="card p-6">
        <p className="text-sm text-brick">
          文章加载失败：{(error as { message?: string })?.message ?? '未找到'}
        </p>
        <button onClick={() => navigate(-1)} className="btn-ghost mt-4 inline-flex">
          <ArrowLeft className="w-4 h-4" />
          返回列表
        </button>
      </div>
    );
  }

  const c = groupColor(article.source_group);
  const transcriptStatusHint = isTranscriptProcessing
    ? (isPodcastArticle ? '转写任务处理中，页面会自动刷新状态。' : '字幕任务处理中，页面会自动刷新状态。')
    : article.transcript_status === 'failed'
      ? `补充失败：${article.transcript_error ?? '请稍后重试'}`
      : article.transcript_status === 'unavailable'
        ? (article.transcript_error ?? '暂未找到可用字幕/转写结果')
        : null;

  const copyTranscript = async () => {
    if (!transcript?.text) return;
    try {
      await navigator.clipboard.writeText(transcript.text);
      toast.success('字幕已复制到剪贴板');
    } catch {
      toast.error('复制失败，请手动选择复制');
    }
  };

  return (
    <article className="max-w-3xl mx-auto space-y-6">
      <button onClick={() => navigate(-1)} className="btn-ghost !h-8 -ml-2 inline-flex">
        <ArrowLeft className="w-4 h-4" />
        返回列表
      </button>

      <header className="space-y-3">
        <div className="flex items-center gap-2 text-[11px] font-mono">
          <span
            className="px-1.5 py-0.5 rounded"
            style={{ background: c.bg, color: c.fg }}
          >
            {article.source_group ?? '—'}
          </span>
          <span className="text-ink/55 dark:text-nightInk/55">{article.source_name}</span>
          <span className="opacity-40">·</span>
          <span className="text-ink/55 dark:text-nightInk/55">
            {formatDateTime(article.published_at ?? article.fetched_at)}
          </span>
          {article.youtube_kind && (
            <>
              <span className="opacity-40">·</span>
              <span className="px-1.5 py-0.5 rounded-full border border-ink/12 dark:border-nightInk/12 text-ink/55 dark:text-nightInk/55 uppercase">
                {article.youtube_kind === 'short'
                  ? 'Short'
                  : article.youtube_kind === 'live'
                    ? 'Live'
                    : 'Video'}
              </span>
            </>
          )}
          {article.author && (
            <>
              <span className="opacity:0.4">·</span>
              <span>{article.author}</span>
            </>
          )}
        </div>
        <h1 className="font-serif text-[2.5rem] leading-tight">{article.title}</h1>
        <div className="flex flex-wrap gap-2">
          <a href={article.url} target="_blank" rel="noreferrer" className="btn-primary">
            <ExternalLink className="w-4 h-4" />
            查看原文
          </a>
          <button
            className="btn-outline"
            onClick={() => fetchContentMu.mutate()}
            disabled={fetchContentMu.isPending || isTranscriptProcessing}
            title="重新抓取正文（trafilatura）"
          >
            <Download className="w-4 h-4" />
            {transcriptActionLabel}
          </button>

          {(hasBodyContent || hasSummary || shouldUseTranscriptAsBody) && (
            <button
              className="btn-outline"
              onClick={() => translateMu.mutate('zh')}
              disabled={translateMu.isPending}
            >
              <Globe className="w-4 h-4" />
              {translateMu.isPending ? '翻译中…' : '🌐 翻译为中文'}
            </button>
          )}
          <button
            className="btn-outline"
            onClick={() => analyzeMu.mutate(false)}
            disabled={analyzeMu.isPending}
          >
            <Sparkles className="w-4 h-4" />
            {analyzeMu.isPending ? '分析中…' : 'AI 内容分析'}
          </button>
        </div>
        {transcriptStatusHint && (
          <p
            className={`text-sm ${
              isTranscriptProcessing
                ? 'text-ink/55 dark:text-nightInk/55'
                : 'text-brick'
            }`}
          >
            {transcriptStatusHint}
          </p>
        )}
      </header>

      {/* YouTube 视频播放器 */}
      {(() => {
        if (!ytMatch) return null;
        const videoId = ytMatch[1];
        const thumb = `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;
        return (
          <section>
            <div className="relative w-full rounded-xl overflow-hidden bg-black" style={{ paddingBottom: '56.25%' }}>
              {ytPlaying ? (
                <iframe
                  className="absolute inset-0 w-full h-full"
                  src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`}
                  title={article.title}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                />
              ) : (
                <button
                  className="absolute inset-0 w-full h-full group"
                  onClick={() => setYtPlaying(true)}
                >
                  <img
                    src={thumb}
                    alt={article.title}
                    className="w-full h-full object-cover"
                  />
                  {/* 红色播放按钮 */}
                  <div className="absolute inset-0 flex items-center justify-center">
                    <div className="w-16 h-12 bg-[#FF0000] rounded-xl flex items-center justify-center shadow-lg group-hover:scale-110 transition-transform duration-150">
                      <svg viewBox="0 0 68 48" className="w-10 h-7 fill-white">
                        <path d="M27 34l18-10L27 14v20z" />
                      </svg>
                    </div>
                  </div>
                </button>
              )}
            </div>
            <p className="mt-1.5 text-right">
              <a
                href={article.url}
                target="_blank"
                rel="noreferrer"
                className="text-xs text-ink/40 dark:text-nightInk/40 hover:text-brick transition-colors"
              >
                在 YouTube 中打开 ↗
              </a>
            </p>
          </section>
        );
      })()}

      {/* 音频播放器（播客专属） */}
      {article.audio_url && (
        <section className="card p-5 space-y-3">
          <div className="flex items-center gap-3">
            {article.cover_image_url && (
              <img
                src={article.cover_image_url}
                alt="封面"
                className="w-16 h-16 rounded-lg object-cover shrink-0"
              />
            )}
            <div className="flex-1 min-w-0">
              <p className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50 mb-1 flex items-center gap-1.5">
                🎙 播客音频
                {article.audio_duration && (
                  <span className="font-mono text-ink/60 dark:text-nightInk/60">
                    {article.audio_duration}
                  </span>
                )}
              </p>
              <p className="text-sm text-ink/70 dark:text-nightInk/70 truncate">{article.title}</p>
            </div>
          </div>
          {/* HTML5 原生播放器 */}
          <audio
            controls
            preload="none"
            className="w-full h-10 accent-brick"
            src={article.audio_url}
          >
            您的浏览器不支持 audio 标签
          </audio>
        </section>
      )}

      <div className="hr-dashed text-ink dark:text-nightInk" />

      {/* 正文 */}
      {(() => {
        if (!hasBodyContent && !hasSummary && !(isYouTubeArticle && trLoading) && !isTranscriptProcessing) {
          return (
            <section className="card p-6 text-sm text-ink/60 dark:text-nightInk/60 leading-relaxed">
              {isPodcastArticle
                ? '当前播客文章还没有可展示的转写全文，页面暂时只会在转写完成后显示文字内容。'
                : '该订阅源未在 Feed 中提供正文内容，仅返回了标题与链接。请点击上方「查看原文」在浏览器中阅读完整文章。'}
            </section>
          );
        }
        return (
          <>
            {isTranscriptProcessing && (
              <section className="card p-6 text-sm text-ink/60 dark:text-nightInk/60 leading-relaxed">
                {isPodcastArticle ? '正在补充转写，完成后会自动显示正文内容。' : '正在补充字幕，完成后会自动显示正文内容。'}
              </section>
            )}
            {hasBodyContent && (
              <section className="space-y-2">
                <SectionToggle
                  title={bodyHeading}
                  expanded={bodyExpanded}
                  onToggle={() => setBodyExpanded((v) => !v)}
                />
                {bodyExpanded && (
                  <div
                    className="prose-like text-[15px] leading-[1.8] text-ink/85 dark:text-nightInk/85
                               [&_a]:text-brick [&_a]:underline [&_a]:underline-offset-2
                               [&_p]:my-3 [&_img]:my-3 [&_img]:max-w-full [&_img]:rounded-md
                               [&_pre]:bg-ink/5 [&_pre]:dark:bg-nightInk/10 [&_pre]:p-3 [&_pre]:rounded [&_pre]:overflow-auto
                               [&_code]:font-mono [&_code]:text-[13px]
                               [&_blockquote]:border-l-2 [&_blockquote]:border-brick/40 [&_blockquote]:pl-3 [&_blockquote]:text-ink/70 [&_blockquote]:dark:text-nightInk/70"
                  >
                    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw]}>
                      {bodyContent}
                    </ReactMarkdown>
                  </div>
                )}
              </section>
            )}
            {!hasBodyContent && (isYouTubeArticle || isPodcastArticle) && (trLoading || isTranscriptProcessing) && (
              <section className="card p-6 text-sm text-ink/60 dark:text-nightInk/60 leading-relaxed">
                {isTranscriptProcessing
                  ? (isPodcastArticle ? '转写补充中…' : '字幕补充中…')
                  : isPodcastArticle
                    ? '转写全文加载中…'
                    : '字幕加载中…'}
              </section>
            )}
            {showSummaryToo && (
              <section className="space-y-2">
                <SectionToggle
                  title={isPodcastArticle ? '节目简介' : '摘要'}
                  expanded={summaryExpanded}
                  onToggle={() => setSummaryExpanded((v) => !v)}
                />
                {summaryExpanded && (
                  <>
                    <div
                      className="prose-like text-[15px] leading-[1.75] text-ink/75 dark:text-nightInk/75 [&_a]:text-brick"
                      dangerouslySetInnerHTML={{ __html: sanitizeHtml(summary) }}
                    />
                    {isPodcastArticle && !hasBodyContent && (
                      <p className="text-xs text-ink/50 dark:text-nightInk/50">
                        当前展示的是 RSS 返回的节目简介，不是完整转写全文。
                      </p>
                    )}
                    {onlyTinySummary && !isPodcastArticle && (
                      <p className="text-xs text-ink/50 dark:text-nightInk/50">
                        该源在 Feed 中仅返回一句摘要，建议点击「查看原文」阅读全文。
                      </p>
                    )}
                  </>
                )}
              </section>
            )}
          </>
        );
      })()}

      {/* 翻译结果 */}
      {article.translated_text && (
        <section className="space-y-2">
          <h2 className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50 flex items-center gap-1.5">
            <Globe className="w-3.5 h-3.5" />
            中文翻译
            <span className="badge-ok !text-[10px] !py-0">{article.translation_lang ?? 'zh'}</span>
          </h2>
          <div className="card p-5 text-[15px] leading-[1.8] text-ink/85 dark:text-nightInk/85 whitespace-pre-wrap">
            {article.translated_text}
          </div>
        </section>
      )}

      {/* AI 七步分析结果 */}
      <section className="card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50 flex items-center gap-1.5">
            <Brain className="w-3.5 h-3.5" />
            AI 内容分析
          </h2>
          <button
            className="btn-ghost !h-7 text-[11px]"
            onClick={() => analyzeMu.mutate(true)}
            disabled={analyzeMu.isPending}
          >
            <RefreshCw className="w-3 h-3" />
            {analyzeMu.isPending ? '分析中…' : '重新分析'}
          </button>
        </div>

        {analysisLoading || analyzeMu.isPending ? (
          <p className="text-sm text-ink/50 dark:text-nightInk/50 py-4 text-center">AI 分析中…</p>
        ) : !analysis ? (
          <div className="py-2 text-center">
            <p className="text-sm text-ink/50 dark:text-nightInk/50 mb-3">暂无分析结果</p>
            <button className="btn-outline !h-8" onClick={() => analyzeMu.mutate(false)}>
              <Sparkles className="w-3.5 h-3.5" />
              立即分析
            </button>
          </div>
        ) : (
          <>
            {/* 标签 + 评分 */}
            <div className="flex flex-wrap items-center gap-2">
              {analysis.domain && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-brick/10 text-brick font-medium">
                  {analysis.domain}
                </span>
              )}
              {analysis.tags.map((t) => (
                <span key={t} className="text-[11px] px-2 py-0.5 rounded-full border border-ink/15 dark:border-nightInk/15 text-ink/60 dark:text-nightInk/60">
                  {t}
                </span>
              ))}
              {analysis.overall_score != null && (
                <span className="ml-auto font-mono text-[11px] px-2 py-0.5 rounded bg-brick/10 text-brick shrink-0">
                  综合 {analysis.overall_score.toFixed(1)} / 10
                </span>
              )}
            </div>

            {/* 六维评分 */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <ScoreBar label="选题价值" score={analysis.score_topic} />
              <ScoreBar label="内容质量" score={analysis.score_content} />
              <ScoreBar label="深度分析" score={analysis.score_depth} />
              <ScoreBar label="实用价值" score={analysis.score_practicality} />
              <ScoreBar label="创新程度" score={analysis.score_innovation} />
              <ScoreBar label="表达质量" score={analysis.score_expression} />
            </div>

            <div className="hr-dashed" />

            {/* 摘要 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              {analysis.summary_zh && (
                <div>
                  <p className="text-xs uppercase tracking-[0.12em] text-ink/50 dark:text-nightInk/50 mb-1.5 flex items-center gap-1">
                    <Lightbulb className="w-3 h-3" /> 中文摘要
                  </p>
                  <p className="leading-relaxed text-ink/80 dark:text-nightInk/80">{analysis.summary_zh}</p>
                </div>
              )}
              {analysis.summary_en && (
                <div>
                  <p className="text-xs uppercase tracking-[0.12em] text-ink/50 dark:text-nightInk/50 mb-1.5 flex items-center gap-1">
                    <TrendingUp className="w-3 h-3" /> English Summary
                  </p>
                  <p className="leading-relaxed text-ink/80 dark:text-nightInk/80">{analysis.summary_en}</p>
                </div>
              )}
            </div>

            {/* 主要观点 */}
            {analysis.main_points.length > 0 && (
              <>
                <div className="hr-dashed" />
                <div>
                  <p className="text-xs uppercase tracking-[0.12em] text-ink/50 dark:text-nightInk/50 mb-2 flex items-center gap-1">
                    <Zap className="w-3 h-3" /> 主要观点
                  </p>
                  <ol className="space-y-2">
                    {analysis.main_points.map((pt, i) => (
                      <li key={i} className="text-sm">
                        <span className="font-medium text-ink dark:text-nightInk">{pt.point}</span>
                        {pt.explanation && (
                          <span className="text-ink/65 dark:text-nightInk/65"> — {pt.explanation}</span>
                        )}
                      </li>
                    ))}
                  </ol>
                </div>
              </>
            )}

            {/* 金句 */}
            {analysis.key_quotes.length > 0 && (
              <>
                <div className="hr-dashed" />
                <div>
                  <p className="text-xs uppercase tracking-[0.12em] text-ink/50 dark:text-nightInk/50 mb-2">
                    💬 金句
                  </p>
                  <ul className="space-y-1.5">
                    {analysis.key_quotes.map((q, i) => (
                      <li key={i} className="text-sm border-l-2 border-brick/30 pl-3 text-ink/75 dark:text-nightInk/75 italic">
                        {q}
                      </li>
                    ))}
                  </ul>
                </div>
              </>
            )}
          </>
        )}
      </section>

      {/* 字幕区块 */}
      {article.has_transcript && !isYouTubeArticle && !shouldUseTranscriptAsBody && (
        <section className="space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h2 className="flex items-center gap-2 text-xs uppercase tracking-[0.18em] text-ink/50 dark:text-nightInk/50">
              <Subtitles className="w-3.5 h-3.5" />
              {isPodcastArticle ? '转写全文' : '字幕'}
              {article.transcript_lang && (
                <span className="badge-ok !text-[10px] !py-0">
                  {article.transcript_lang}
                  {article.transcript_is_auto ? ' · auto' : ''}
                </span>
              )}
            </h2>
            <div className="flex items-center gap-2">
              <input
                className="input !h-8 w-48"
                placeholder={isPodcastArticle ? '在转写全文中搜索…' : '在字幕中搜索…'}
                value={subQ}
                onChange={(e) => setSubQ(e.target.value)}
              />
              <button className="btn-outline !h-8" onClick={() => setShowTranscript((v) => !v)}>
                {showTranscript ? '折叠' : '展开'}
              </button>
              <button
                className="btn-outline !h-8"
                onClick={copyTranscript}
                disabled={!transcript?.text}
              >
                <Copy className="w-3.5 h-3.5" />
                复制
              </button>
            </div>
          </div>

          {showTranscript && (
            <div className="card p-5 font-mono text-[13px] leading-[1.8] whitespace-pre-wrap max-h-[60vh] overflow-auto">
              {trLoading && <span className="text-ink/50 dark:text-nightInk/50">加载字幕中…</span>}
              {!trLoading && isTranscriptProcessing && (
                <span className="text-ink/50 dark:text-nightInk/50">
                  {isPodcastArticle ? '转写补充中，页面会自动刷新…' : '字幕补充中，页面会自动刷新…'}
                </span>
              )}
              {trError && (
                <span className="text-brick">
                  字幕读取失败：{(trError as { message?: string })?.message ?? '—'}
                </span>
              )}
              {!trLoading && !trError && transcript?.text && (
                <span>
                  {highlighted.split('__MARK__').map((chunk, i) => {
                    if (i === 0) return chunk;
                    const [hit, rest = ''] = chunk.split('__ENDMARK__');
                    return (
                      <span key={i}>
                        <mark className="bg-brick/20 text-brick px-0.5 rounded-sm">{hit}</mark>
                        {rest}
                      </span>
                    );
                  })}
                </span>
              )}
            </div>
          )}
        </section>
      )}
    </article>
  );
}
