import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowUp,
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Copy,
  ExternalLink,
  FileText,
  Layers3,
  LoaderCircle,
  MessageSquareText,
  RefreshCw,
  Sparkles,
  Square,
  Twitter,
  Wand2,
  X,
  AlertCircle,
  CheckCircle2,
  Terminal,
} from 'lucide-react';
import EmptyState from '@/components/feedback/EmptyState';
import { getArticle } from '@/api/articles';
import { useCurationAiRuns, useCurationAiRun } from '@/hooks/useArticles';
import { listWriterAgents, listWriterSkills, rescanWriterAgents } from '@/api/writer';
import { useToast } from '@/components/ui/Toast';
import { useWriterStream, type WriterEvent, type StreamState } from '@/hooks/useWriterStream';
import type {
  ArticleDetail,
  CurationAiResult,
  WriterArticleBlock,
  WriterSkill,
  WriterTopicInput,
  WriterTweetItem,
  WriterThreadPost,
} from '@/types/api';

type PlatformTab = 'twitter' | 'wechat';
type TwitterMode = 'tweets' | 'thread';
type ArticleMetaLite = { title: string; source_name: string | null; score: number | null };

// ---------- Helpers ----------

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  values.forEach((value) => {
    const normalized = value?.trim();
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    result.push(normalized);
  });
  return result;
}

function stripUrls(value: string): string {
  return value.replace(/https?:\/\/\S+/gi, '').replace(/\s{2,}/g, ' ').trim();
}

function excerptText(value: string, maxLength: number = 1800): string {
  const normalized = stripUrls(value).replace(/\n{3,}/g, '\n\n').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength).trim()}...`;
}

function resolveArticleTitle(
  articleId: number,
  articleDetailsById: Map<number, ArticleDetail>,
  articleMetaById: Map<number, ArticleMetaLite>,
): string | null {
  return articleDetailsById.get(articleId)?.title?.trim()
    || articleMetaById.get(articleId)?.title?.trim()
    || null;
}

function sanitizeArticleReferenceText(
  value: string | null | undefined,
  articleDetailsById: Map<number, ArticleDetail>,
  articleMetaById: Map<number, ArticleMetaLite>,
): string {
  let result = stripUrls(value ?? '');
  const articleIds = new Set<number>([
    ...articleDetailsById.keys(),
    ...articleMetaById.keys(),
  ]);

  articleIds.forEach((articleId) => {
    const title = resolveArticleTitle(articleId, articleDetailsById, articleMetaById);
    if (!title) return;
    const replacement = `《${title}》`;
    const patterns = [
      new RegExp(`文章\\s*#?\\s*${articleId}\\b`, 'g'),
      new RegExp(`\\b${articleId}\\s*文章\\b`, 'g'),
      new RegExp(`article\\s*#?\\s*${articleId}\\b`, 'gi'),
      new RegExp(`来源[:：]?\\s*#?\\s*${articleId}\\b`, 'g'),
      new RegExp(`\\(#?${articleId}\\)`, 'g'),
    ];
    patterns.forEach((pattern) => {
      result = result.replace(pattern, replacement);
    });
    if (result.trim() === String(articleId)) {
      result = replacement;
    }
  });

  return result.trim();
}

function buildArticleContext(article: ArticleDetail): string {
  const sourceLabel = [article.source_name, article.author].filter(Boolean).join(' · ');
  const body = excerptText(article.content || article.translated_text || article.summary || '', 2200);
  const parts = [`### 《${stripUrls(article.title)}》`];
  if (sourceLabel) {
    parts.push(`来源：${stripUrls(sourceLabel)}`);
  }
  if (body) {
    parts.push(body);
  }
  return parts.join('\n');
}

async function fetchRelatedArticleDetails(articleIds: number[]): Promise<ArticleDetail[]> {
  const results = await Promise.all(
    articleIds.map(async (articleId) => {
      try {
        return await getArticle(articleId);
      } catch {
        return null;
      }
    }),
  );
  return results.filter((item): item is ArticleDetail => Boolean(item));
}

function topicIdeaToInput(
  idea: CurationAiResult['topic_ideas'][number],
  curationResult: CurationAiResult | null,
  articleDetailsById: Map<number, ArticleDetail>,
  articleMetaById: Map<number, ArticleMetaLite>,
): WriterTopicInput {
  const relatedArticleIds = new Set(idea.related_article_ids);
  const clusters = curationResult?.aggregated_analysis.theme_clusters ?? [];
  const reusableMaterial = curationResult?.aggregated_analysis.reusable_material;
  const opinionSpectrum = curationResult?.aggregated_analysis.opinion_spectrum;

  const relatedClusters = clusters.filter((cluster) =>
    cluster.articles.some((article) => relatedArticleIds.has(article.id)),
  );

  const relatedArticles = uniqueStrings([
    ...idea.related_article_ids.map((articleId) => {
      const article = articleDetailsById.get(articleId);
      if (!article) return '';
      const summary = excerptText(article.summary || article.content || article.translated_text || '', 280);
      const source = article.source_name ? ` · ${article.source_name}` : '';
      return summary ? `${stripUrls(article.title)}${source}｜${summary}` : `${stripUrls(article.title)}${source}`;
    }),
    ...relatedClusters.flatMap((cluster) =>
      cluster.articles
        .filter((article) => relatedArticleIds.has(article.id))
        .map((article) => `${article.title}${article.source_name ? ` · ${article.source_name}` : ''}`),
    ),
    ...(reusableMaterial?.high_score_references ?? [])
      .filter((article) => relatedArticleIds.has(article.article_id))
      .map((article) => `${article.title}：${article.summary}`),
  ].map((item) => stripUrls(item)));

  const relatedArticleContents = uniqueStrings(
    idea.related_article_ids
      .map((articleId) => articleDetailsById.get(articleId))
      .filter((article): article is ArticleDetail => Boolean(article))
      .map((article) => buildArticleContext(article)),
  );

  const relatedThemes = uniqueStrings(
    relatedClusters.flatMap((cluster) => [cluster.name, cluster.description]).map((item) => stripUrls(item)),
  );

  const relatedViewpoints = uniqueStrings([
    ...relatedClusters.flatMap((cluster) => cluster.core_viewpoints),
    ...relatedClusters.flatMap((cluster) => cluster.internal_differences),
    ...(opinionSpectrum?.consensus ?? [])
      .filter((item) => item.supporting_article_ids.some((id) => relatedArticleIds.has(id)))
      .map((item) => item.viewpoint),
    ...(opinionSpectrum?.controversy ?? []).flatMap((item) =>
      item.side_a_article_ids.some((id) => relatedArticleIds.has(id))
        || item.side_b_article_ids.some((id) => relatedArticleIds.has(id))
        ? [`争议主题：${item.topic}`, `正方：${item.side_a}`, `反方：${item.side_b}`]
        : [],
    ),
  ].map((item) => stripUrls(item)));

  const sourceEvidence = uniqueStrings([
    ...idea.content_skeleton.body.flatMap((block) => [
      block.method ? `${block.point}｜方法：${block.method}` : block.point,
      block.source_ref ? `${block.point}｜来源：${block.source_ref}` : '',
    ]),
    ...(opinionSpectrum?.weak_signals ?? [])
      .filter((item) => item.source_article_ids.some((id) => relatedArticleIds.has(id)))
      .map((item) => `${item.signal}｜${item.why_notable}`),
    ...(reusableMaterial?.high_score_references ?? [])
      .filter((item) => relatedArticleIds.has(item.article_id))
      .map((item) => `${item.title}｜可借鉴：${item.reference_value}`),
  ].map((item) => sanitizeArticleReferenceText(item, articleDetailsById, articleMetaById)));

  const relatedQuotes = uniqueStrings([
    ...relatedClusters.flatMap((cluster) =>
      cluster.top_quotes
        .filter((quote) => relatedArticleIds.has(quote.source_article_id))
        .map((quote) => quote.quote),
    ),
    ...(reusableMaterial?.golden_quotes ?? [])
      .filter((quote) => relatedArticleIds.has(quote.source_article_id))
      .map((quote) => `${quote.quote}${quote.potential_use ? `｜用途：${quote.potential_use}` : ''}`),
  ].map((item) => stripUrls(item)));

  return {
    title: stripUrls(idea.title),
    core_message: sanitizeArticleReferenceText(idea.core_message, articleDetailsById, articleMetaById),
    source_type: stripUrls(idea.source_type),
    source_detail: sanitizeArticleReferenceText(idea.source_detail, articleDetailsById, articleMetaById),
    content_skeleton_opening: sanitizeArticleReferenceText(
      idea.content_skeleton.opening,
      articleDetailsById,
      articleMetaById,
    ),
    content_skeleton_body: idea.content_skeleton.body.map((block) =>
      [
        sanitizeArticleReferenceText(block.point, articleDetailsById, articleMetaById),
        block.method ? `方法：${stripUrls(block.method)}` : '',
        block.source_ref
          ? `来源：${sanitizeArticleReferenceText(block.source_ref, articleDetailsById, articleMetaById)}`
          : '',
      ]
        .filter(Boolean)
        .join('｜'),
    ),
    content_skeleton_climax: sanitizeArticleReferenceText(
      idea.content_skeleton.climax,
      articleDetailsById,
      articleMetaById,
    ),
    content_skeleton_closing: sanitizeArticleReferenceText(
      idea.content_skeleton.closing,
      articleDetailsById,
      articleMetaById,
    ),
    differentiator: sanitizeArticleReferenceText(idea.differentiator, articleDetailsById, articleMetaById),
    engagement_hook: sanitizeArticleReferenceText(idea.engagement_hook, articleDetailsById, articleMetaById),
    writing_style: stripUrls(idea.suggested_writing_approach.style),
    target_audience: stripUrls(idea.suggested_writing_approach.target_audience),
    platform_reason: sanitizeArticleReferenceText(idea.platform_reason, articleDetailsById, articleMetaById),
    desired_reader_reaction: stripUrls(idea.suggested_writing_approach.desired_reader_reaction),
    title_options: idea.title_options.map((option) => `${stripUrls(option.title)}｜${stripUrls(option.style)}｜${stripUrls(option.why)}`),
    related_themes: relatedThemes,
    related_articles: relatedArticles,
    related_article_contents: relatedArticleContents,
    related_viewpoints: relatedViewpoints,
    source_evidence: sourceEvidence,
    related_quotes: relatedQuotes,
  };
}

function statusLabel(label: string): string {
  const map: Record<string, string> = {
    initializing: '初始化中…',
    running: '生成中…',
    parsing: '解析结果…',
    streaming: '正在输出…',
    thinking: '思考中…',
  };
  return map[label] || label;
}

function writerModeToSkillMode(mode: 'tweets' | 'thread' | 'article'): string {
  if (mode === 'tweets') return 'short';
  return mode;
}

function skillPillValues(skill: WriterSkill): string[] {
  return [
    skill.platform === 'twitter' ? '推特' : skill.platform === 'wechat' ? '公众号' : '',
    skill.tone,
    skill.structure,
    skill.evidence_policy,
  ].filter(Boolean);
}

function skillFooterLabel(skill: WriterSkill): string {
  const parts = [
    skill.title_strategy ? `开头：${skill.title_strategy}` : '',
    skill.cta_style ? `收尾：${skill.cta_style}` : '',
  ].filter(Boolean);
  return parts.join(' · ');
}

function skillSummarySentence(skill: WriterSkill | null): string {
  if (!skill) {
    return '当前模式下没有可用 Skill，将仅使用基础写作指令。';
  }
  return [
    skill.tone || '语气稳定',
    skill.structure || '结构清晰',
    skill.evidence_policy ? `证据策略：${skill.evidence_policy}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

// ---------- Sub-components ----------

function TweetCard({
  tweet,
  index,
  onCopy,
}: {
  tweet: WriterTweetItem;
  index: number;
  onCopy: (text: string) => void;
}) {
  return (
    <div className="card p-4">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-ink/50">#{index + 1}</span>
          <span className="badge bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">{tweet.angle}</span>
          <span className="badge bg-purple-50 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300">{tweet.hook_type}</span>
        </div>
        <button
          onClick={() => onCopy(tweet.content)}
          className="p-1.5 text-ink/40 hover:text-ink/60 hover:bg-ink/5 rounded transition-colors"
          title="复制"
        >
          <Copy className="w-4 h-4" />
        </button>
      </div>
      <p className="text-ink whitespace-pre-wrap">{tweet.content}</p>
    </div>
  );
}

function ThreadPostCard({
  post,
  onCopy,
}: {
  post: WriterThreadPost;
  onCopy: (text: string) => void;
}) {
  const roleStyles: Record<string, string> = {
    hook: 'bg-amber-50/50 border-amber-200/50 dark:bg-amber-900/10 dark:border-amber-700/30',
    body: '',
    cta: 'bg-moss/5 border-moss/20 dark:bg-moss/10',
  };
  const roleLabels: Record<string, string> = {
    hook: 'Hook',
    body: '正文',
    cta: 'CTA',
  };
  return (
    <div className={`card p-4 ${roleStyles[post.role] || ''}`}>
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <span className="w-6 h-6 flex items-center justify-center bg-ink/5 rounded-full text-sm font-medium text-ink/60">
            {post.position}
          </span>
          <span className="badge bg-ink/5 text-ink/60">
            {roleLabels[post.role] || post.role}
          </span>
        </div>
        <button
          onClick={() => onCopy(post.content)}
          className="p-1.5 text-ink/40 hover:text-ink/60 hover:bg-ink/5 rounded transition-colors"
          title="复制"
        >
          <Copy className="w-4 h-4" />
        </button>
      </div>
      <p className="text-ink whitespace-pre-wrap">{post.content}</p>
      {(post.image_prompt || post.image_caption || post.transition_to_next) && (
        <div className="mt-3 space-y-2 rounded-2xl border border-ink/8 bg-ink/[0.02] p-3">
          {post.image_prompt && (
            <div>
              <div className="text-[11px] uppercase tracking-[0.16em] text-ink/35">配图建议</div>
              <div className="mt-1 text-sm leading-6 text-ink/70 whitespace-pre-wrap">{post.image_prompt}</div>
            </div>
          )}
          {post.image_caption && (
            <div className="text-xs leading-5 text-ink/50">
              图注：{post.image_caption}
            </div>
          )}
          {post.transition_to_next && (
            <div className="text-xs leading-5 text-ink/45">
              下一条过渡：{post.transition_to_next}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ArticleBlockView({ block }: { block: WriterArticleBlock }) {
  if (block.type === 'heading') {
    const HeadingTag = block.level >= 3 ? 'h4' : 'h3';
    return <HeadingTag className="font-serif text-xl leading-tight text-ink">{block.text}</HeadingTag>;
  }

  if (block.type === 'quote') {
    return (
      <blockquote className="rounded-2xl border-l-4 border-brick/40 bg-brick/5 px-4 py-3">
        <div className="text-sm leading-7 text-ink whitespace-pre-wrap">{block.text}</div>
        {block.caption && <div className="mt-2 text-xs text-ink/45">{block.caption}</div>}
      </blockquote>
    );
  }

  if (block.type === 'list') {
    return (
      <div className="rounded-2xl border border-ink/8 bg-ink/[0.02] px-4 py-3">
        {block.title && <div className="text-sm font-medium text-ink">{block.title}</div>}
        <ul className="mt-2 space-y-2 text-sm leading-6 text-ink/75">
          {(block.items ?? []).map((item) => (
            <li key={item} className="flex gap-2">
              <span className="mt-[7px] h-1.5 w-1.5 rounded-full bg-brick/60" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (block.type === 'image') {
    return (
      <div className="rounded-3xl border border-dashed border-ink/15 bg-paperAlt/60 p-5">
        <div className="text-[11px] uppercase tracking-[0.16em] text-ink/35">插图建议</div>
        <div className="mt-2 text-sm leading-7 text-ink whitespace-pre-wrap">
          {block.image_prompt || '等待补充配图提示词'}
        </div>
        {block.caption && <div className="mt-3 text-xs text-ink/50">图注：{block.caption}</div>}
        {block.alt && <div className="mt-1 text-[11px] text-ink/35">Alt：{block.alt}</div>}
      </div>
    );
  }

  if (block.type === 'callout') {
    return (
      <div className="rounded-2xl border border-blue-200/60 bg-blue-50/60 px-4 py-3 dark:border-blue-700/30 dark:bg-blue-900/10">
        {(block.title || block.variant) && (
          <div className="text-sm font-medium text-ink">
            {block.title || block.variant}
          </div>
        )}
        <div className="mt-1 text-sm leading-6 text-ink/75 whitespace-pre-wrap">{block.text}</div>
      </div>
    );
  }

  if (block.type === 'divider') {
    return <div className="border-t border-dashed border-ink/12" />;
  }

  return <p className="text-[15px] leading-8 text-ink whitespace-pre-wrap">{block.text}</p>;
}

type StreamToolUseEvent = Extract<WriterEvent, { type: 'tool_use' }>;
type StreamToolResultEvent = Extract<WriterEvent, { type: 'tool_result' }>;
type StreamUsageEvent = Extract<WriterEvent, { type: 'usage' }>;

type StreamBlock =
  | { kind: 'start'; event: Extract<WriterEvent, { type: 'start' }> }
  | { kind: 'status'; event: Extract<WriterEvent, { type: 'status' }> }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; use: StreamToolUseEvent; result?: StreamToolResultEvent }
  | { kind: 'usage'; event: StreamUsageEvent }
  | { kind: 'result'; event: Extract<WriterEvent, { type: 'result' }> }
  | { kind: 'error'; event: Extract<WriterEvent, { type: 'error' }> }
  | { kind: 'end'; event: Extract<WriterEvent, { type: 'end' }> };

type WriterChatTurn = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  kind: 'generation' | 'chat' | 'rewrite';
};

type StructuredWriterResult = {
  type: 'tweets' | 'thread' | 'article';
  data: unknown;
};

function buildGenerationRequestLabel(
  mode: 'tweets' | 'thread' | 'article',
  topicTitle: string,
  count: number,
): string {
  if (mode === 'tweets') {
    return `请基于当前选题生成 ${count} 条短推：${topicTitle}`;
  }
  if (mode === 'thread') {
    return `请基于当前选题生成一组 Thread：${topicTitle}`;
  }
  return `请基于当前选题生成一篇公众号文章：${topicTitle}`;
}

function formatResultForChat(result: StructuredWriterResult | null): string {
  if (!result) return '';
  if (result.type === 'tweets') {
    const tweets = (result.data as { tweets?: WriterTweetItem[] } | null)?.tweets ?? [];
    return tweets.map((tweet, index) => `#${index + 1}\n${tweet.content}`).join('\n\n');
  }
  if (result.type === 'thread') {
    const thread = result.data as { title?: string; posts?: WriterThreadPost[] } | null;
    return (thread?.posts ?? []).map((post) => `${post.position}. ${post.content}`).join('\n\n');
  }
  const article = result.data as { title?: string; digest?: string; blocks?: WriterArticleBlock[] } | null;
  return [article?.title, article?.digest, formatArticleBlocksAsMarkdown(article?.blocks ?? [])].filter(Boolean).join('\n\n');
}

function formatThreadForCopy(thread: { title: string; posts: WriterThreadPost[] } | null): string {
  if (!thread) return '';
  return [
    thread.title,
    ...thread.posts.map((post) => `${post.position}. ${post.content}`),
  ].filter(Boolean).join('\n\n');
}

function formatArticleBlocksAsMarkdown(blocks: WriterArticleBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case 'heading':
          return `${'#'.repeat(Math.min(Math.max(block.level || 2, 1), 6))} ${block.text}`.trim();
        case 'paragraph':
          return block.text;
        case 'quote':
          return [block.text ? `> ${block.text}` : '', block.caption ? `> ${block.caption}` : '']
            .filter(Boolean)
            .join('\n');
        case 'list':
          return (block.items ?? []).map((item) => `- ${item}`).join('\n');
        case 'image':
          return [
            '[配图建议]',
            block.image_prompt,
            block.caption ? `图注：${block.caption}` : '',
            block.alt ? `Alt：${block.alt}` : '',
          ].filter(Boolean).join('\n');
        case 'callout':
          return [
            `[${block.variant || 'callout'}]${block.title ? ` ${block.title}` : ''}`,
            block.text,
          ].filter(Boolean).join('\n');
        case 'divider':
          return '---';
        default:
          return [block.title, block.text, ...(block.items ?? [])].filter(Boolean).join('\n');
      }
    })
    .filter(Boolean)
    .join('\n\n');
}

function formatDuration(durationMs?: number): string | null {
  if (typeof durationMs !== 'number' || Number.isNaN(durationMs)) return null;
  if (durationMs < 1000) return `${durationMs}ms`;
  return `${(durationMs / 1000).toFixed(durationMs >= 10_000 ? 0 : 1)}s`;
}

function truncateForPanel(text: string, maxLength = 1200): { content: string; truncated: boolean } {
  if (text.length <= maxLength) {
    return { content: text, truncated: false };
  }
  return {
    content: `${text.slice(0, maxLength)}\n\n...[已截断，完整内容见 writer-ai-dialogue.log 或终端输出]`,
    truncated: true,
  };
}

function buildStreamBlocks(events: WriterEvent[]): StreamBlock[] {
  const blocks: StreamBlock[] = [];
  const toolIndexes = new Map<string, number>();

  for (const event of events) {
    if (event.type === 'text_delta') {
      const last = blocks[blocks.length - 1];
      if (last?.kind === 'text') {
        last.text += event.delta;
      } else {
        blocks.push({ kind: 'text', text: event.delta });
      }
      continue;
    }

    if (event.type === 'tool_use') {
      toolIndexes.set(event.id, blocks.length);
      blocks.push({ kind: 'tool', use: event });
      continue;
    }

    if (event.type === 'tool_result') {
      const index = toolIndexes.get(event.id);
      const target = index == null ? undefined : blocks[index];
      if (target?.kind === 'tool') {
        target.result = event;
      } else {
        blocks.push({
          kind: 'tool',
          use: { type: 'tool_use', id: event.id, name: 'Tool', command: undefined },
          result: event,
        });
      }
      continue;
    }

    if (event.type === 'start') {
      blocks.push({ kind: 'start', event });
      continue;
    }
    if (event.type === 'status') {
      blocks.push({ kind: 'status', event });
      continue;
    }
    if (event.type === 'usage') {
      blocks.push({ kind: 'usage', event });
      continue;
    }
    if (event.type === 'result') {
      blocks.push({ kind: 'result', event });
      continue;
    }
    if (event.type === 'error') {
      blocks.push({ kind: 'error', event });
      continue;
    }
    if (event.type === 'end') {
      blocks.push({ kind: 'end', event });
    }
  }

  return blocks;
}

function lastUsageEvent(events: WriterEvent[]): StreamUsageEvent | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event?.type === 'usage') return event;
  }
  return undefined;
}

function firstStartEvent(events: WriterEvent[]): Extract<WriterEvent, { type: 'start' }> | undefined {
  return events.find((event): event is Extract<WriterEvent, { type: 'start' }> => event.type === 'start');
}

function formatReasoningLabel(value: string): string {
  switch (value) {
    case 'low':
      return '低';
    case 'medium':
      return '中';
    case 'high':
      return '高';
    case 'xhigh':
      return '超高';
    default:
      return value || '中';
  }
}

function formatModelLabel(value: string, fallback?: string): string {
  if (value.startsWith('gpt-5.')) return value.replace('gpt-', '');
  if (fallback?.startsWith('GPT-5.')) return fallback.replace('GPT-', '');
  return fallback || value;
}

function CapabilityOptionRow({
  title,
  subtitle,
  selected,
  onClick,
}: {
  title: string;
  subtitle?: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center justify-between rounded-[18px] px-3 py-3 text-left transition-colors ${
        selected ? 'bg-brick/8 text-ink' : 'text-ink/80 hover:bg-ink/[0.04]'
      }`}
    >
      <div className="min-w-0">
        <div className="text-[15px] font-medium tracking-[-0.01em]">{title}</div>
        {subtitle ? <div className="mt-0.5 text-[11px] text-ink/38">{subtitle}</div> : null}
      </div>
      {selected ? (
        <Check className="h-4 w-4 flex-shrink-0 text-brick" />
      ) : (
        <ChevronRight className="h-4 w-4 flex-shrink-0 text-ink/22" />
      )}
    </button>
  );
}

function AgentCapabilityPicker({
  modelOptions,
  reasoningOptions,
  selectedModel,
  selectedReasoning,
  onModelChange,
  onReasoningChange,
}: {
  modelOptions: Array<{ id: string; label: string }>;
  reasoningOptions: Array<{ id: string; label: string }>;
  selectedModel: string;
  selectedReasoning: string;
  onModelChange: (value: string) => void;
  onReasoningChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  if (modelOptions.length === 0 && reasoningOptions.length === 0) return null;

  const selectedModelLabel = formatModelLabel(
    selectedModel,
    modelOptions.find((option) => option.id === selectedModel)?.label,
  );
  const selectedReasoningLabel = formatReasoningLabel(selectedReasoning);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className={`inline-flex h-10 items-center gap-1.5 rounded-full border px-2.5 shadow-sm transition-all ${
          open
            ? 'border-brick/25 bg-white text-ink'
            : 'border-ink/10 bg-paper/85 text-ink/82 hover:border-ink/20 hover:bg-white/90'
        }`}
      >
        <span className="text-[13px] font-medium tracking-[-0.01em]">{selectedModelLabel}</span>
        <span className="rounded-full bg-brick/10 px-1.5 py-0.5 text-[10px] text-brick">{selectedReasoningLabel}</span>
        <ChevronDown className={`h-3.5 w-3.5 text-ink/35 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open ? (
        <div className="absolute bottom-[calc(100%+10px)] right-0 z-20 w-[280px] overflow-hidden rounded-[28px] border border-ink/10 bg-white/95 p-3 shadow-card backdrop-blur-xl">
          {reasoningOptions.length > 0 ? (
            <div>
              <div className="px-3 pb-2 pt-1 text-[11px] uppercase tracking-[0.18em] text-ink/34">智能</div>
              <div className="space-y-1">
                {reasoningOptions.map((option) => (
                  <CapabilityOptionRow
                    key={option.id}
                    title={formatReasoningLabel(option.id)}
                    subtitle={option.id === 'medium' ? '平衡速度与深入度' : undefined}
                    selected={option.id === selectedReasoning}
                    onClick={() => {
                      onReasoningChange(option.id);
                      setOpen(false);
                    }}
                  />
                ))}
              </div>
            </div>
          ) : null}

          {reasoningOptions.length > 0 && modelOptions.length > 0 ? (
            <div className="mx-3 my-3 h-px bg-ink/8" />
          ) : null}

          {modelOptions.length > 0 ? (
            <div>
              <div className="px-3 pb-2 pt-1 text-[11px] uppercase tracking-[0.18em] text-ink/34">模型</div>
              <div className="space-y-1">
                {modelOptions.map((option) => (
                  <CapabilityOptionRow
                    key={option.id}
                    title={formatModelLabel(option.id, option.label)}
                    subtitle={option.id === 'gpt-5.5' ? '优先质量，适合成稿与深推理' : '更稳更省，适合高频试跑'}
                    selected={option.id === selectedModel}
                    onClick={() => {
                      onModelChange(option.id);
                      setOpen(false);
                    }}
                  />
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function WaitingPill({ streamState, lastStatus }: { streamState: StreamState; lastStatus?: string }) {
  if (streamState === 'idle' || streamState === 'done' || streamState === 'error') return null;
  return (
    <div className="rounded-full border border-brick/20 bg-brick/5 px-3 py-1.5 text-[11px] text-brick inline-flex items-center gap-2">
      <LoaderCircle className="w-3 h-3 animate-spin" />
      <span>{lastStatus ? statusLabel(lastStatus) : '等待首个输出…'}</span>
    </div>
  );
}

function StatusPill({ label, detail }: { label: string; detail?: string }) {
  return (
    <div className="inline-flex items-center gap-1.5 rounded-full border border-ink/10 bg-paper/70 dark:bg-white/[0.03] px-2.5 py-1 text-[11px] text-ink/55">
      <span className="w-1.5 h-1.5 rounded-full bg-brick/70" />
      <span>{statusLabel(label)}</span>
      {detail ? <span className="text-ink/35">· {detail}</span> : null}
    </div>
  );
}

function ToolCallCard({ use, result }: { use: StreamToolUseEvent; result?: StreamToolResultEvent }) {
  const commandPreview = use.command ? truncateForPanel(use.command, 280) : null;
  const resultPreview = result?.output ? truncateForPanel(result.output, 1600) : null;
  return (
    <div className="rounded-lg border border-ink/10 bg-paper/80 dark:bg-white/[0.02] overflow-hidden">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-ink/8 text-[11px] text-ink/55">
        <Terminal className="w-3 h-3 text-brick/80" />
        <span className="font-medium text-ink/70">{use.name}</span>
        <span className="font-mono text-ink/35 truncate">{use.command || use.id}</span>
      </div>
      {commandPreview ? (
        <pre className="max-h-28 overflow-y-auto px-3 py-2 text-[11px] leading-relaxed text-ink/70 whitespace-pre-wrap break-words font-mono bg-ink/[0.025]">
          {commandPreview.content}
        </pre>
      ) : null}
      {result ? (
        <div className={`${result.isError ? 'text-red-500 bg-red-50/70 dark:bg-red-950/20' : 'text-ink/58'}`}>
          <pre className="max-h-72 overflow-y-auto px-3 py-2 text-[11px] whitespace-pre-wrap break-words font-mono">
            {resultPreview?.content || (result.isError ? '命令执行失败' : '命令已完成')}
          </pre>
          {(result.truncated || resultPreview?.truncated) ? (
            <div className="border-t border-ink/8 px-3 py-1.5 text-[10px] text-ink/35">
              输出已折叠，只显示前一部分
            </div>
          ) : null}
        </div>
      ) : (
        <div className="px-3 py-2 text-[11px] text-ink/35">执行中…</div>
      )}
    </div>
  );
}

function UsageCard({ event }: { event: StreamUsageEvent }) {
  const parts = [
    typeof event.inputTokens === 'number' ? `输入 ${event.inputTokens}` : null,
    typeof event.outputTokens === 'number' ? `输出 ${event.outputTokens}` : null,
    typeof event.costUsd === 'number' ? `$${event.costUsd.toFixed(4)}` : null,
    formatDuration(event.durationMs),
  ].filter(Boolean);

  if (parts.length === 0) return null;

  return (
    <div className="text-[11px] text-ink/42 px-1">
      {parts.join(' · ')}
    </div>
  );
}

function StreamRunHeader({
  startEvent,
  lastStatus,
  usage,
  streamState,
}: {
  startEvent?: Extract<WriterEvent, { type: 'start' }>;
  lastStatus?: string;
  usage?: StreamUsageEvent;
  streamState: StreamState;
}) {
  const usageParts = [
    typeof usage?.inputTokens === 'number' ? `输入 ${usage.inputTokens}` : null,
    typeof usage?.outputTokens === 'number' ? `输出 ${usage.outputTokens}` : null,
    typeof usage?.costUsd === 'number' ? `$${usage.costUsd.toFixed(4)}` : null,
    formatDuration(usage?.durationMs),
  ].filter(Boolean);

  return (
    <div className="rounded-2xl border border-ink/8 bg-paper/90 dark:bg-white/[0.03] px-3.5 py-3 shadow-sm backdrop-blur">
      <div className="flex items-start gap-2">
        <div className="mt-0.5 flex h-8 w-8 items-center justify-center rounded-2xl bg-brick/10 text-brick">
          <Bot className="w-3.5 h-3.5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[12px] font-medium text-ink">AI 协作</span>
            {startEvent?.bin ? (
              <span className="rounded-full bg-ink/5 px-2 py-0.5 text-[10px] text-ink/60 font-mono">{startEvent.bin}</span>
            ) : null}
          </div>
          <div className="mt-0.5 text-[10px] uppercase tracking-[0.16em] text-ink/30">
            OpenDesign-like stream
          </div>
          <div className="mt-2 flex items-center gap-2 flex-wrap text-[11px] text-ink/42">
            <span>{lastStatus ? statusLabel(lastStatus) : streamState === 'done' ? '已完成' : '等待开始'}</span>
            {usageParts.length > 0 ? <span>· {usageParts.join(' · ')}</span> : null}
          </div>
        </div>
        {streamState === 'connecting' || streamState === 'streaming' || streamState === 'parsing' ? (
          <LoaderCircle className="w-3.5 h-3.5 animate-spin text-brick/70 mt-1" />
        ) : null}
      </div>
    </div>
  );
}

function StreamTextCard({ text }: { text: string }) {
  const preview = truncateForPanel(text, 1800);
  return (
    <div className="rounded-2xl border border-ink/8 bg-paper/90 dark:bg-white/[0.03] px-3.5 py-3 shadow-sm">
      <div className="max-h-80 overflow-y-auto text-[12px] leading-6 text-ink/78 whitespace-pre-wrap break-words">
        {preview.content}
      </div>
      {preview.truncated ? <div className="mt-2 text-[10px] text-ink/35">文本过长，已折叠显示</div> : null}
    </div>
  );
}

function ChatBubble({ turn }: { turn: WriterChatTurn }) {
  const isUser = turn.role === 'user';
  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[92%] rounded-3xl px-3.5 py-3 text-[12px] leading-6 whitespace-pre-wrap break-words shadow-sm ${
          isUser
            ? 'bg-brick text-paper'
            : 'border border-ink/8 bg-paper/95 text-ink/82 dark:bg-white/[0.035]'
        }`}
      >
        <div className={`mb-1.5 text-[10px] uppercase tracking-[0.16em] ${isUser ? 'text-paper/70' : 'text-ink/35'}`}>
          {isUser ? '你' : 'AI 助手'}
        </div>
        <div>{turn.content}</div>
      </div>
    </div>
  );
}

function ResultSummary({ event }: { event: Extract<WriterEvent, { type: 'result' }> }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-emerald-200/70 bg-emerald-50/70 dark:bg-emerald-950/20 px-3 py-2 text-[11px] text-emerald-700 dark:text-emerald-300">
      <CheckCircle2 className="w-3.5 h-3.5" />
      <span>结构化结果已完成：{event.resultType || 'unknown'}</span>
    </div>
  );
}

function EndSummary({ event }: { event: Extract<WriterEvent, { type: 'end' }> }) {
  return (
    <div className="text-[11px] text-ink/35 px-1">
      {event.status === 'succeeded' ? '执行结束 · 成功' : `执行结束 · ${event.exitCode ?? 'unknown'}`}
    </div>
  );
}

function SkillPresetOptionRow({
  title,
  description,
  pills,
  detail,
  selected,
  hint,
  onClick,
}: {
  title: string;
  description: string;
  pills: string[];
  detail?: string;
  selected: boolean;
  hint?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full rounded-2xl border px-3 py-2.5 text-left transition-colors ${
        selected
          ? 'border-brick bg-brick/6 ring-1 ring-brick/15 shadow-sm'
          : 'border-ink/8 bg-paper/80 hover:border-ink/15 hover:bg-ink/[0.02]'
      }`}
    >
      <div className="flex items-start gap-3">
        <div
          className={`mt-1 h-3.5 w-3.5 flex-shrink-0 rounded-full border-2 ${
            selected ? 'border-brick bg-brick' : 'border-ink/20'
          }`}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <div className="truncate text-sm font-medium text-ink">{title}</div>
            {hint ? (
              <span className="rounded-full bg-ink/5 px-2 py-0.5 text-[10px] text-ink/45">{hint}</span>
            ) : null}
          </div>
          <div className="mt-1 line-clamp-1 text-xs leading-5 text-ink/55">{description}</div>
          {pills.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {pills.slice(0, 3).map((pill) => (
                <span key={pill} className="badge bg-ink/5 text-ink/60 text-[10px]">
                  {pill}
                </span>
              ))}
            </div>
          ) : null}
          {detail ? (
            <div className="mt-2 text-[11px] leading-5 text-ink/40">
              {detail}
            </div>
          ) : null}
        </div>
      </div>
    </button>
  );
}

// ---------- Main Page ----------

export default function WriterPage() {
  const toast = useToast();

  // ---- Curation runs ----
  const { data: runsData = [], isLoading: runsLoading } = useCurationAiRuns(20);
  const [runIndex, setRunIndex] = useState(0);
  const currentRun = runsData[runIndex] ?? null;

  const { data: runData, isLoading: runLoading } = useCurationAiRun(currentRun?.run_id ?? null);
  const curationResult = runData ?? null;

  // ---- Agents & Skills ----
  const queryClient = useQueryClient();
  const { data: agentsData = [] } = useQuery({
    queryKey: ['writer-agents'],
    queryFn: listWriterAgents,
    staleTime: 5 * 60 * 1000,
  });
  const rescanMutation = useMutation({
    mutationFn: rescanWriterAgents,
    onSuccess: (data) => {
      queryClient.setQueryData(['writer-agents'], data);
      toast.success('已重新扫描 CLI Agent');
    },
    onError: () => toast.error('扫描失败'),
  });
  const { data: skillsData = [] } = useQuery({
    queryKey: ['writer-skills'],
    queryFn: listWriterSkills,
    staleTime: 5 * 60 * 1000,
  });
  const [selectedAgentId, setSelectedAgentId] = useState<string>('codex');
  const [selectedAgentModel, setSelectedAgentModel] = useState<string>('');
  const [selectedAgentReasoning, setSelectedAgentReasoning] = useState<string>('');
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [isSkillPickerOpen, setIsSkillPickerOpen] = useState(false);

  useEffect(() => {
    if (agentsData.length === 0) return;
    const hasSelected = agentsData.some((agent) => agent.id === selectedAgentId);
    if (hasSelected) return;
    const fallback = agentsData.find((agent) => agent.id === 'codex')
      ?? agentsData.find((agent) => agent.available)
      ?? agentsData[0];
    if (fallback) {
      setSelectedAgentId(fallback.id);
    }
  }, [agentsData, selectedAgentId]);
  const selectedAgent = useMemo(
    () => agentsData.find((agent) => agent.id === selectedAgentId) ?? null,
    [agentsData, selectedAgentId],
  );
  const selectedAgentModelOptions = selectedAgent?.model_options ?? [];
  const selectedAgentReasoningOptions = selectedAgent?.reasoning_options ?? [];

  useEffect(() => {
    if (selectedAgentModelOptions.length === 0) {
      if (selectedAgentModel !== '') setSelectedAgentModel('');
      return;
    }
    if (selectedAgentModelOptions.some((option) => option.id === selectedAgentModel)) return;
    setSelectedAgentModel(selectedAgentModelOptions[0]?.id ?? '');
  }, [selectedAgentModel, selectedAgentModelOptions]);

  useEffect(() => {
    if (selectedAgentReasoningOptions.length === 0) {
      if (selectedAgentReasoning !== '') setSelectedAgentReasoning('');
      return;
    }
    if (selectedAgentReasoningOptions.some((option) => option.id === selectedAgentReasoning)) return;
    setSelectedAgentReasoning(selectedAgentReasoningOptions[0]?.id ?? '');
  }, [selectedAgentReasoning, selectedAgentReasoningOptions]);

  // ---- Writing state ----
  const [platformTab, setPlatformTab] = useState<PlatformTab>('twitter');
  const [twitterMode, setTwitterMode] = useState<TwitterMode>('tweets');
  const [tweetCount, setTweetCount] = useState(5);
  const [activeTopicId, setActiveTopicId] = useState<number | null>(null);
  const [isTopicWorkspaceOpen, setIsTopicWorkspaceOpen] = useState(false);
  const [chatTurns, setChatTurns] = useState<WriterChatTurn[]>([]);
  const [chatDraft, setChatDraft] = useState('');
  const [latestStructuredResult, setLatestStructuredResult] = useState<StructuredWriterResult | null>(null);
  const [activeRunId, setActiveRunId] = useState<number | null>(null);
  const [activeRunKind, setActiveRunKind] = useState<'generation' | 'chat' | 'rewrite' | null>(null);
  const [followupResponseMode, setFollowupResponseMode] = useState<'chat' | 'structured'>('chat');
  const currentMode: 'tweets' | 'thread' | 'article' = platformTab === 'wechat' ? 'article' : twitterMode;
  const currentSkillMode = writerModeToSkillMode(currentMode);

  // ---- SSE stream ----
  const stream = useWriterStream();
  const chatEndRef = useRef<HTMLDivElement>(null);
  const runSeqRef = useRef(0);
  const finalizedRunRef = useRef<number | null>(null);

  // Auto-scroll chat area
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [stream.events.length]);

  // ---- Derived ----
  const availableTopics = useMemo(() => {
    if (!curationResult) return [];
    const marked = curationResult.topic_ideas.filter((idea) => idea.is_adopted || idea.is_favorite);
    return marked.length > 0 ? marked : curationResult.topic_ideas;
  }, [curationResult]);

  const activeTopic = useMemo(() => {
    if (availableTopics.length === 0) return null;
    if (activeTopicId === null) return availableTopics[0];
    return availableTopics.find((t) => t.id === activeTopicId) ?? availableTopics[0];
  }, [availableTopics, activeTopicId]);

  const articleMap = useMemo(() => {
    const map = new Map<number, ArticleMetaLite>();
    if (!curationResult) return map;
    curationResult.aggregated_analysis.theme_clusters.forEach((cluster) => {
      cluster.articles.forEach((a) => {
        map.set(a.id, { title: a.title, source_name: a.source_name, score: a.overall_score });
      });
    });
    curationResult.aggregated_analysis.reusable_material.high_score_references.forEach((ref) => {
      if (!map.has(ref.article_id)) {
        map.set(ref.article_id, { title: ref.title, source_name: null, score: ref.score });
      }
    });
    return map;
  }, [curationResult]);
  const relatedArticleIds = useMemo(() => activeTopic?.related_article_ids ?? [], [activeTopic]);
  const { data: relatedArticleDetails = [] } = useQuery<ArticleDetail[]>({
    queryKey: ['writer-related-articles', relatedArticleIds],
    queryFn: () => fetchRelatedArticleDetails(relatedArticleIds),
    enabled: relatedArticleIds.length > 0,
    staleTime: 5 * 60 * 1000,
  });
  const isStreaming = stream.state === 'connecting' || stream.state === 'streaming' || stream.state === 'parsing';
  const streamBlocks = useMemo(() => buildStreamBlocks(stream.events), [stream.events]);
  const lastStatus = useMemo(() => {
    for (let i = stream.events.length - 1; i >= 0; i -= 1) {
      const event = stream.events[i];
      if (event?.type === 'status') return event.label;
    }
    return undefined;
  }, [stream.events]);
  const startEvent = useMemo(() => firstStartEvent(stream.events), [stream.events]);
  const usageEvent = useMemo(() => lastUsageEvent(stream.events), [stream.events]);
  const latestAssistantText = useMemo(() => {
    for (let i = chatTurns.length - 1; i >= 0; i -= 1) {
      const turn = chatTurns[i];
      if (turn?.role === 'assistant' && turn.content.trim()) return turn.content;
    }
    return '';
  }, [chatTurns]);
  const compatibleSkills = useMemo(
    () => skillsData.filter((skill) => skill.mode === currentSkillMode),
    [currentSkillMode, skillsData],
  );
  const recommendedSkill = compatibleSkills[0] ?? null;
  const selectedSkill = compatibleSkills.find((skill) => skill.id === selectedSkillId) ?? null;
  const effectiveSkill = selectedSkill ?? recommendedSkill;

  useEffect(() => {
    if (!selectedSkillId) return;
    if (compatibleSkills.some((skill) => skill.id === selectedSkillId)) return;
    setSelectedSkillId(null);
  }, [compatibleSkills, selectedSkillId]);

  async function loadRelatedArticleDetailsMap(): Promise<Map<number, ArticleDetail>> {
    if (relatedArticleIds.length === 0) {
      return new Map();
    }
    const details =
      relatedArticleDetails.length === relatedArticleIds.length
        ? relatedArticleDetails
        : await queryClient.fetchQuery({
            queryKey: ['writer-related-articles', relatedArticleIds],
            queryFn: () => fetchRelatedArticleDetails(relatedArticleIds),
            staleTime: 5 * 60 * 1000,
          });
    return new Map(details.map((article) => [article.id, article]));
  }

  // ---- Typed result extraction ----
  const resultTweets = useMemo<WriterTweetItem[]>(() => {
    if (!latestStructuredResult || latestStructuredResult.type !== 'tweets') return [];
    const d = latestStructuredResult.data as { tweets?: WriterTweetItem[] } | null;
    return d?.tweets ?? [];
  }, [latestStructuredResult]);

  const resultThread = useMemo<{ title: string; posts: WriterThreadPost[] } | null>(() => {
    if (!latestStructuredResult || latestStructuredResult.type !== 'thread') return null;
    const d = latestStructuredResult.data as { title?: string; posts?: WriterThreadPost[] } | null;
    if (!d?.posts) return null;
    return { title: d.title ?? '', posts: d.posts };
  }, [latestStructuredResult]);

  const resultArticle = useMemo<{ title: string; digest: string; blocks: WriterArticleBlock[] } | null>(() => {
    if (!latestStructuredResult || latestStructuredResult.type !== 'article') return null;
    const d = latestStructuredResult.data as { title?: string; digest?: string; blocks?: WriterArticleBlock[] } | null;
    if (!d) return null;
    return { title: d.title ?? '', digest: d.digest ?? '', blocks: d.blocks ?? [] };
  }, [latestStructuredResult]);

  // ---- Handlers ----
  const handleCopy = (text: string) => {
    navigator.clipboard.writeText(text).then(
      () => toast.success('已复制到剪贴板'),
      () => toast.error('复制失败'),
    );
  };

  useEffect(() => {
    if (activeRunId == null) return;
    if (stream.state !== 'done' && stream.state !== 'error') return;
    if (finalizedRunRef.current === activeRunId) return;

    finalizedRunRef.current = activeRunId;

    if (
      stream.result
      && (stream.result.type === 'tweets' || stream.result.type === 'thread' || stream.result.type === 'article')
    ) {
      setLatestStructuredResult(stream.result as StructuredWriterResult);
    }

    const assistantContent = stream.state === 'error'
      ? (stream.error || '生成失败')
      : stream.result?.type === 'chat'
        ? String((stream.result.data as { content?: string } | null)?.content ?? stream.textBuffer).trim()
        : activeRunKind === 'generation'
          ? '已生成完成，结构化结果已更新到左侧。'
          : activeRunKind === 'rewrite'
            ? '已根据追问更新左侧结构化结果。'
          : formatResultForChat(
              stream.result
                && (stream.result.type === 'tweets' || stream.result.type === 'thread' || stream.result.type === 'article')
                ? (stream.result as StructuredWriterResult)
                : null,
            ).trim() || stream.textBuffer.trim();

    if (assistantContent) {
      setChatTurns((prev) => [
        ...prev,
        {
          id: `assistant-${activeRunId}`,
          role: 'assistant',
          content: assistantContent,
          kind: activeRunKind === 'generation' ? 'generation' : activeRunKind === 'rewrite' ? 'rewrite' : 'chat',
        },
      ]);
    }

    setActiveRunId(null);
    setActiveRunKind(null);
  }, [activeRunId, activeRunKind, stream.error, stream.result, stream.state, stream.textBuffer]);

  const startConversationRun = (
    kind: 'generation' | 'chat' | 'rewrite',
    userContent: string,
    body: Parameters<typeof stream.startStream>[0],
  ) => {
    const runId = runSeqRef.current + 1;
    runSeqRef.current = runId;
    finalizedRunRef.current = null;
    setChatTurns((prev) => [
      ...prev,
      { id: `user-${runId}`, role: 'user', content: userContent, kind },
    ]);
    setActiveRunId(runId);
    setActiveRunKind(kind);
    void stream.startStream(body);
  };

  const handleGenerate = async () => {
    if (!activeTopic) {
      toast.error('请先选择选题');
      return;
    }
    const relatedDetailsMap = await loadRelatedArticleDetailsMap();
    const input = topicIdeaToInput(activeTopic, curationResult, relatedDetailsMap, articleMap);
    const mode = currentMode;
    startConversationRun('generation', buildGenerationRequestLabel(mode, activeTopic.title, tweetCount), {
      mode: currentMode,
      topics: [input],
      count: tweetCount,
      agent_id: selectedAgentId,
      model: selectedAgentModelOptions.length > 0 ? selectedAgentModel : null,
      reasoning: selectedAgentReasoningOptions.length > 0 ? selectedAgentReasoning : null,
      skill_id: selectedSkillId,
      conversation: chatTurns.map((turn) => ({ role: turn.role, content: turn.content })),
      response_mode: 'structured',
    });
  };

  const handleSendChat = async () => {
    const userMessage = chatDraft.trim();
    if (!userMessage) return;
    if (!activeTopic) {
      toast.error('请先选择选题');
      return;
    }
    const relatedDetailsMap = await loadRelatedArticleDetailsMap();
    const input = topicIdeaToInput(activeTopic, curationResult, relatedDetailsMap, articleMap);
    setChatDraft('');
    const runKind = followupResponseMode === 'structured' ? 'rewrite' : 'chat';
    startConversationRun(runKind, userMessage, {
      mode: currentMode,
      topics: [input],
      count: tweetCount,
      agent_id: selectedAgentId,
      model: selectedAgentModelOptions.length > 0 ? selectedAgentModel : null,
      reasoning: selectedAgentReasoningOptions.length > 0 ? selectedAgentReasoning : null,
      skill_id: selectedSkillId,
      conversation: chatTurns.map((turn) => ({ role: turn.role, content: turn.content })),
      user_message: userMessage,
      latest_result: latestStructuredResult ? (latestStructuredResult.data as Record<string, unknown>) : null,
      latest_text: latestAssistantText || null,
      response_mode: followupResponseMode,
    });
  };

  const handlePrevRun = () => {
    if (runIndex > 0) {
      setRunIndex(runIndex - 1);
      setActiveTopicId(null);
    }
  };

  const handleNextRun = () => {
    if (runIndex < runsData.length - 1) {
      setRunIndex(runIndex + 1);
      setActiveTopicId(null);
    }
  };

  // ---- Early returns ----
  if (runsLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <LoaderCircle className="w-8 h-8 animate-spin text-brick" />
      </div>
    );
  }

  if (runsData.length === 0) {
    return (
      <div className="p-6">
        <EmptyState
          icon={<FileText className="w-12 h-12 text-ink/30" />}
          title="暂无聚合分析结果"
          hint="请先在聚合内容页生成 AI 分析"
          action={
            <a href="/curation" className="btn-primary">
              前往聚合内容页
            </a>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* ========== Header ========== */}
      <div className="flex-shrink-0 px-6 pt-5 pb-4 border-b border-ink/10">
        <div className="flex flex-wrap items-center gap-4">
          <h1 className="text-xl font-bold text-ink">内容写作</h1>
        </div>
      </div>

      {/* ========== Dual-pane body ========== */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[1fr,360px]">
        {/* -------- LEFT PANE: Config + Topic + Generate + Result -------- */}
        <div className="flex flex-col min-h-0 border-r border-ink/10 lg:min-w-[480px]">
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
            <section className="card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Layers3 className="w-4 h-4 text-brick" />
                  <span className="text-sm font-medium text-ink">选题上下文</span>
                </div>
                <div className="flex items-center gap-2">
                  <a href="/curation" className="text-xs text-brick hover:text-brick/80">前往聚合页 →</a>
                  <button
                    type="button"
                    onClick={() => setIsTopicWorkspaceOpen(true)}
                    className="rounded-full border border-brick/15 bg-brick/5 px-3 py-1 text-[11px] text-brick transition-colors hover:bg-brick/10"
                  >
                    展开工作台
                  </button>
                </div>
              </div>
              {runLoading || !curationResult ? (
                <div className="flex items-center justify-center py-8">
                  <LoaderCircle className="w-5 h-5 animate-spin text-brick" />
                </div>
              ) : (
                <div className="grid gap-3 lg:grid-cols-[minmax(0,0.95fr),minmax(0,1.25fr)]">
                  <div className="rounded-2xl border border-ink/8 bg-ink/[0.02] p-3.5">
                    <div className="flex items-center gap-2">
                      <button onClick={handlePrevRun} disabled={runIndex === 0} className="p-1 rounded hover:bg-ink/5 disabled:opacity-30 transition-colors">
                        <ChevronLeft className="w-4 h-4 text-ink/60" />
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] uppercase tracking-[0.16em] text-ink/35">聚合分析批次</div>
                        <div className="mt-1 text-sm font-medium text-ink truncate">{currentRun?.preview_topics?.[0] ?? '未命名分析'}</div>
                        <div className="mt-1 text-xs text-ink/45">
                          {runIndex + 1} / {runsData.length} · {currentRun?.article_count ?? 0} 篇 · {new Date(currentRun?.created_at ?? '').toLocaleDateString()}
                        </div>
                      </div>
                      <button onClick={handleNextRun} disabled={runIndex >= runsData.length - 1} className="p-1 rounded hover:bg-ink/5 disabled:opacity-30 transition-colors">
                        <ChevronRight className="w-4 h-4 text-ink/60" />
                      </button>
                    </div>
                  </div>
                  <div className="rounded-2xl border border-brick/15 bg-brick/5 p-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] uppercase tracking-[0.16em] text-brick/70">当前选题</div>
                        <div className="mt-1 text-sm font-medium text-ink leading-6">
                          {activeTopic?.title ?? '请在工作台里选择选题'}
                        </div>
                        <div className="mt-1 text-xs leading-5 text-ink/55">
                          {activeTopic?.core_message ?? '当前批次的选题、聚合线索和文章关联会在弹窗里完整展开。'}
                        </div>
                      </div>
                      <div className="flex-shrink-0 rounded-full bg-paper/80 px-2.5 py-1 text-[11px] text-brick">
                        {availableTopics.length} 个候选
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>

            {!runLoading && curationResult && (
              <>
                {/* Platform & mode */}
                <div className="flex items-center gap-3 flex-wrap">
                  <div className="flex items-center gap-3 flex-wrap min-w-0 flex-1">
                    <div className="flex rounded-lg border border-ink/10 overflow-hidden">
                      <button
                        onClick={() => setPlatformTab('twitter')}
                        className={`flex items-center gap-1.5 px-3 py-1.5 text-sm ${
                          platformTab === 'twitter' ? 'bg-brick text-paper' : 'text-ink hover:bg-ink/5'
                        }`}
                      >
                        <Twitter className="w-3.5 h-3.5" />推特
                      </button>
                      <button
                        onClick={() => setPlatformTab('wechat')}
                        className={`flex items-center gap-1.5 px-3 py-1.5 text-sm ${
                          platformTab === 'wechat' ? 'bg-brick text-paper' : 'text-ink hover:bg-ink/5'
                        }`}
                      >
                        <MessageSquareText className="w-3.5 h-3.5" />公众号
                      </button>
                    </div>

                    {platformTab === 'twitter' && (
                      <>
                        <div className="flex rounded-lg border border-ink/10 overflow-hidden">
                          <button
                            onClick={() => setTwitterMode('tweets')}
                            className={`px-3 py-1.5 text-sm ${twitterMode === 'tweets' ? 'bg-ink/10 text-ink font-medium' : 'text-ink/60 hover:bg-ink/5'}`}
                          >
                            短推
                          </button>
                          <button
                            onClick={() => setTwitterMode('thread')}
                            className={`px-3 py-1.5 text-sm ${twitterMode === 'thread' ? 'bg-ink/10 text-ink font-medium' : 'text-ink/60 hover:bg-ink/5'}`}
                          >
                            Thread
                          </button>
                        </div>
                        {twitterMode === 'tweets' && (
                          <select
                            value={tweetCount}
                            onChange={(e) => setTweetCount(parseInt(e.target.value, 10))}
                            className="input text-sm py-1"
                          >
                            {[3, 5, 7, 10].map((n) => (
                              <option key={n} value={n}>{n} 条</option>
                            ))}
                          </select>
                        )}
                      </>
                    )}
                  </div>

                  {isStreaming ? (
                    <button
                      onClick={stream.abort}
                      className="inline-flex items-center justify-center gap-2 rounded-lg border border-red-300 px-3.5 py-2 text-sm font-medium text-red-600 transition-colors hover:bg-red-50 dark:border-red-700 dark:text-red-400 dark:hover:bg-red-900/10"
                    >
                      <Square className="w-4 h-4" />
                      停止生成
                    </button>
                  ) : (
                    <button
                      onClick={handleGenerate}
                      disabled={!activeTopic}
                      className="btn-primary justify-center whitespace-nowrap"
                    >
                      <Sparkles className="w-4 h-4" />
                      {activeTopic ? `基于「${activeTopic.title.slice(0, 16)}…」开始生成` : '请选择选题'}
                    </button>
                  )}
                </div>

                <section className="rounded-2xl border border-ink/8 bg-paper/85 px-3.5 py-2.5">
                  <div className="flex items-center gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                      <Wand2 className="h-4 w-4 flex-shrink-0 text-brick" />
                      <span className="flex-shrink-0 text-ink/55">Skill</span>
                      <span className="flex-shrink-0 text-ink/25">·</span>
                      <span className="truncate font-medium text-ink">
                        {effectiveSkill?.name ?? '基础写作模式'}
                      </span>
                      <span className="flex-shrink-0 text-xs text-ink/35">
                        {selectedSkillId == null ? '自动' : '手动'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsSkillPickerOpen((prev) => !prev)}
                      className="inline-flex flex-shrink-0 items-center gap-1 rounded-full border border-ink/10 bg-paper px-2.5 py-1 text-[11px] text-ink/60 transition-colors hover:border-ink/20 hover:bg-paper/90"
                    >
                      <span>{isSkillPickerOpen ? '收起' : '展开'}</span>
                      <ChevronRight className={`h-3.5 w-3.5 transition-transform ${isSkillPickerOpen ? 'rotate-90' : ''}`} />
                    </button>
                  </div>

                  {isSkillPickerOpen ? (
                    <div className="mt-3 border-t border-ink/8 pt-3">
                      <div className="rounded-xl border border-brick/10 bg-brick/5 px-3 py-2.5 text-xs leading-5 text-ink/58">
                        {selectedSkillId == null
                          ? recommendedSkill
                            ? `当前自动使用 ${recommendedSkill.name}。${skillSummarySentence(recommendedSkill)}`
                            : '当前模式下没有可用 Skill，将只使用基础写作指令。'
                          : `${selectedSkill?.description || '已为当前生成显式指定 Skill。'}${selectedSkill ? ` ${skillSummarySentence(selectedSkill)}` : ''}`}
                      </div>
                      <div className="mt-3 space-y-2">
                        <SkillPresetOptionRow
                          title="自动选择"
                          description={recommendedSkill
                            ? `默认使用 ${recommendedSkill.name}，会按当前写作模式自动匹配。`
                            : '当前模式下没有可用 Skill，会退回基础写作指令。'}
                          pills={recommendedSkill ? skillPillValues(recommendedSkill) : []}
                          detail={recommendedSkill ? skillSummarySentence(recommendedSkill) : undefined}
                          selected={selectedSkillId == null}
                          hint="推荐"
                          onClick={() => {
                            setSelectedSkillId(null);
                            setIsSkillPickerOpen(false);
                          }}
                        />
                        {compatibleSkills.map((skill) => (
                          <SkillPresetOptionRow
                            key={skill.id}
                            title={skill.name}
                            description={skill.description}
                            pills={skillPillValues(skill)}
                            detail={
                              [
                                skillFooterLabel(skill),
                                (skill.anti_patterns ?? []).length > 0
                                  ? `避免：${(skill.anti_patterns ?? []).slice(0, 2).join('、')}`
                                  : '',
                              ]
                                .filter(Boolean)
                                .join(' · ')
                            }
                            selected={selectedSkill?.id === skill.id}
                            onClick={() => {
                              setSelectedSkillId(skill.id);
                              setIsSkillPickerOpen(false);
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  ) : null}
                </section>

                {/* Result panel */}
                <div className="pt-2">
                  <RightPane
                    streamState={stream.state}
                    tweets={resultTweets}
                    thread={resultThread}
                    article={resultArticle}
                    mode={currentMode}
                    onCopy={handleCopy}
                  />
                </div>
              </>
            )}
          </div>

        </div>

        {/* -------- RIGHT PANE: AI Chat Stream (OpenDesign-ish) -------- */}
        <div className="flex min-h-0 flex-col bg-[#f6f3ee] dark:bg-white/[0.02]">
          <div className="border-b border-ink/8 px-4 py-3.5">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-2xl bg-brick/10 text-brick">
                <Bot className="h-3.5 w-3.5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[12px] font-medium text-ink">AI 协作</div>
                <div className="text-[10px] uppercase tracking-[0.16em] text-ink/35">
                  OpenDesign-style sidebar
                </div>
              </div>
              {isStreaming ? (
                <div className="flex items-center gap-1.5 rounded-full border border-brick/15 bg-brick/5 px-2 py-1 text-[10px] text-brick">
                  <LoaderCircle className="h-3 w-3 animate-spin" />
                  <span>{lastStatus ? statusLabel(lastStatus) : '处理中'}</span>
                </div>
              ) : null}
            </div>
            <div className="mt-3 rounded-[22px] border border-ink/8 bg-paper/78 px-3 py-3 shadow-sm backdrop-blur">
              <div className="flex items-center gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <div className="flex h-8 w-8 items-center justify-center rounded-2xl bg-brick/8 text-brick">
                    <Bot className="h-4 w-4" />
                  </div>
                  <select
                    value={selectedAgentId}
                    onChange={(e) => setSelectedAgentId(e.target.value)}
                    className="input h-10 min-w-0 flex-1 border-ink/10 bg-white/80 text-sm"
                  >
                    {agentsData.map((a) => (
                      <option key={a.id} value={a.id} disabled={!a.available}>
                        {a.label}{a.type === 'cli' ? ' (CLI)' : ''}{!a.available ? ' · 未安装' : a.version ? ` · ${a.version.split(' ')[0]}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  onClick={() => rescanMutation.mutate()}
                  disabled={rescanMutation.isPending}
                  title="重新扫描本地 CLI 工具"
                  className="flex h-9 w-9 items-center justify-center rounded-full text-ink/40 transition-colors hover:bg-ink/5 hover:text-ink/60 disabled:opacity-40"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${rescanMutation.isPending ? 'animate-spin' : ''}`} />
                </button>
              </div>

            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
            {chatTurns.length === 0 && streamBlocks.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center rounded-3xl border border-dashed border-ink/10 bg-paper/60 px-6 py-10 text-center text-xs text-ink/35">
                <Terminal className="mb-3 h-6 w-6 text-ink/20" />
                <div>这里会显示 AI 协作过程</div>
                <div className="mt-1">生成完成后，可直接继续追问、改写、扩写</div>
              </div>
            ) : (
              <>
                {chatTurns.map((turn) => (
                  <ChatBubble key={turn.id} turn={turn} />
                ))}
                {isStreaming || stream.state === 'error' ? (
                  <StreamRunHeader
                    startEvent={startEvent}
                    lastStatus={lastStatus}
                    usage={usageEvent}
                    streamState={stream.state}
                  />
                ) : null}
                {streamBlocks.map((block, index) => {
                  if (block.kind === 'start') {
                    return null;
                  }
                  if (block.kind === 'status') {
                    return null;
                  }
                  if (block.kind === 'text') {
                    return isStreaming && activeRunKind === 'chat' ? <StreamTextCard key={index} text={block.text} /> : null;
                  }
                  if (block.kind === 'tool') {
                    return isStreaming ? <ToolCallCard key={index} use={block.use} result={block.result} /> : null;
                  }
                  if (block.kind === 'usage') {
                    return null;
                  }
                  if (block.kind === 'result') {
                    return null;
                  }
                  if (block.kind === 'error') {
                    return (
                      <div
                        key={index}
                        className="flex items-start gap-2 rounded-lg border border-red-200/70 bg-red-50/70 dark:bg-red-950/20 px-3 py-2 text-[11px] text-red-600 dark:text-red-300"
                      >
                        <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                        <span className="whitespace-pre-wrap break-words">{block.event.message}</span>
                      </div>
                    );
                  }
                  return <EndSummary key={index} event={block.event} />;
                })}

                <div ref={chatEndRef} />
              </>
            )}
          </div>

          <div className="border-t border-ink/8 bg-paper/70 px-4 py-3 backdrop-blur">
            <div className="rounded-3xl border border-ink/10 bg-paper px-3 py-3 shadow-sm">
              <div className="mb-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFollowupResponseMode('chat')}
                  className={`rounded-full px-3 py-1 text-[11px] transition-colors ${
                    followupResponseMode === 'chat'
                      ? 'bg-ink text-paper'
                      : 'bg-ink/5 text-ink/55 hover:bg-ink/10'
                  }`}
                >
                  继续对话
                </button>
                <button
                  type="button"
                  onClick={() => latestStructuredResult && setFollowupResponseMode('structured')}
                  disabled={!latestStructuredResult}
                  className={`rounded-full px-3 py-1 text-[11px] transition-colors disabled:opacity-40 ${
                    followupResponseMode === 'structured'
                      ? 'bg-brick text-paper'
                      : 'bg-brick/8 text-brick hover:bg-brick/12'
                  }`}
                >
                  回写左侧
                </button>
              </div>
              <textarea
                value={chatDraft}
                onChange={(e) => setChatDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    handleSendChat();
                  }
                }}
                placeholder="继续让 AI 修改、追问、扩写。快捷键 Cmd/Ctrl + Enter 发送"
                className="min-h-[84px] w-full resize-none bg-transparent text-sm leading-6 text-ink outline-none placeholder:text-ink/28"
                disabled={!activeTopic || isStreaming}
              />
              <div className="mt-2 flex items-center justify-end gap-2 border-t border-ink/8 pt-2">
                <div className="flex items-center gap-2">
                  <AgentCapabilityPicker
                    modelOptions={selectedAgentModelOptions}
                    reasoningOptions={selectedAgentReasoningOptions}
                    selectedModel={selectedAgentModel}
                    selectedReasoning={selectedAgentReasoning}
                    onModelChange={setSelectedAgentModel}
                    onReasoningChange={setSelectedAgentReasoning}
                  />
                </div>
                <button
                  onClick={handleSendChat}
                  disabled={!chatDraft.trim() || !activeTopic || isStreaming}
                  title={followupResponseMode === 'structured' ? '改写并回写' : '发送'}
                  aria-label={followupResponseMode === 'structured' ? '改写并回写' : '发送'}
                  className="inline-flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-2xl bg-brick text-paper shadow-sm transition-all hover:bg-brick/90 active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ArrowUp className="h-5 w-5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <TopicWorkspaceModal
        open={isTopicWorkspaceOpen}
        onClose={() => setIsTopicWorkspaceOpen(false)}
        currentRun={currentRun}
        runIndex={runIndex}
        totalRuns={runsData.length}
        runLoading={runLoading}
        curationResult={curationResult}
        availableTopics={availableTopics}
        activeTopic={activeTopic}
        articleMap={articleMap}
        onPrevRun={handlePrevRun}
        onNextRun={handleNextRun}
        onSelectTopic={(topicId) => setActiveTopicId(topicId)}
      />
    </div>
  );
}

// ========== RIGHT PANE ==========

function RightPane({
  streamState,
  tweets,
  thread,
  article,
  mode,
  onCopy,
}: {
  streamState: StreamState;
  tweets: WriterTweetItem[];
  thread: { title: string; posts: WriterThreadPost[] } | null;
  article: { title: string; digest: string; blocks: WriterArticleBlock[] } | null;
  mode: 'tweets' | 'thread' | 'article';
  onCopy: (text: string) => void;
}) {
  const isActive = streamState === 'connecting' || streamState === 'streaming' || streamState === 'parsing';
  const hasResult = tweets.length > 0 || thread !== null || article !== null;

  // Idle / no result
  if (streamState === 'idle' && !hasResult) {
    return (
      <EmptyState
        icon={<Sparkles className="w-12 h-12 text-ink/20" />}
        title="选择选题后点击生成"
        hint="左侧选择选题和平台，然后点击生成按钮"
      />
    );
  }

  // Streaming
  if (isActive && !hasResult) {
    return (
      <div className="relative">
        <div className="absolute inset-0 flex items-center justify-center z-10 pointer-events-none">
          <div className="flex items-center gap-2 bg-paper/90 dark:bg-nightPaper/90 backdrop-blur rounded-full px-4 py-2 shadow-lg">
            <LoaderCircle className="w-4 h-4 animate-spin text-brick" />
            <span className="text-sm text-ink/70">生成中…</span>
          </div>
        </div>
        <div className="flex items-center justify-center py-24">
          <LoaderCircle className="w-8 h-8 animate-spin text-brick/40" />
        </div>
      </div>
    );
  }

  // Error without result
  if (streamState === 'error' && !hasResult) {
    return (
      <EmptyState
        icon={<AlertCircle className="w-12 h-12 text-red-400" />}
        title="生成失败"
        hint="请检查左侧错误信息，稍后重试"
      />
    );
  }

  // Has result
  return (
    <div className="space-y-4">
      {/* Tweets */}
      {mode === 'tweets' && tweets.length > 0 && (
        <>
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-semibold text-ink">短推结果 ({tweets.length})</h3>
            <button
              onClick={() => onCopy(tweets.map((t) => t.content).join('\n\n'))}
              className="flex items-center gap-1.5 text-sm text-ink/50 hover:text-ink/70 transition-colors"
            >
              <Copy className="w-3.5 h-3.5" />复制全部
            </button>
          </div>
          <div className="space-y-3">
            {tweets.map((tweet, idx) => (
              <TweetCard key={idx} tweet={tweet} index={idx} onCopy={onCopy} />
            ))}
          </div>
        </>
      )}

      {/* Thread */}
      {mode === 'thread' && thread && (
        <>
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-semibold text-ink">{thread.title || 'Thread'}</h3>
            <button
              onClick={() => onCopy(formatThreadForCopy(thread))}
              className="flex items-center gap-1.5 text-sm text-ink/50 hover:text-ink/70 transition-colors"
            >
              <Copy className="w-3.5 h-3.5" />复制全部
            </button>
          </div>
          <div className="space-y-3">
            {thread.posts.map((post) => (
              <ThreadPostCard key={post.position} post={post} onCopy={onCopy} />
            ))}
          </div>
        </>
      )}

      {/* Article */}
      {mode === 'article' && article && (
        <>
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-semibold text-ink">{article.title}</h3>
            <button
              onClick={() => onCopy(formatArticleBlocksAsMarkdown(article.blocks))}
              className="flex items-center gap-1.5 text-sm text-ink/50 hover:text-ink/70 transition-colors"
            >
              <Copy className="w-3.5 h-3.5" />复制 Markdown
            </button>
          </div>
          <p className="text-sm text-ink/50">{article.digest}</p>
          <div className="card p-6 space-y-5">
            {article.blocks.map((block, index) => (
              <ArticleBlockView key={`${block.type}-${index}`} block={block} />
            ))}
          </div>
        </>
      )}

      {/* Still streaming overlay when result already arrived but stream not ended */}
      {isActive && hasResult && (
        <div className="flex items-center gap-2 text-sm text-ink/50">
          <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
          <span>仍在处理中…</span>
        </div>
      )}
    </div>
  );
}

// ========== TOPIC WORKSPACE ==========

function TopicWorkspaceModal({
  open,
  onClose,
  currentRun,
  runIndex,
  totalRuns,
  runLoading,
  curationResult,
  availableTopics,
  activeTopic,
  articleMap,
  onPrevRun,
  onNextRun,
  onSelectTopic,
}: {
  open: boolean;
  onClose: () => void;
  currentRun: { preview_topics?: string[]; article_count?: number; created_at?: string } | null;
  runIndex: number;
  totalRuns: number;
  runLoading: boolean;
  curationResult: CurationAiResult | null;
  availableTopics: CurationAiResult['topic_ideas'];
  activeTopic: CurationAiResult['topic_ideas'][number] | null;
  articleMap: Map<number, { title: string; source_name: string | null; score: number | null }>;
  onPrevRun: () => void;
  onNextRun: () => void;
  onSelectTopic: (topicId: number) => void;
}) {
  if (!open) return null;

  const themeClusterCount = curationResult?.aggregated_analysis.theme_clusters.length ?? 0;
  const quoteCount = curationResult?.aggregated_analysis.reusable_material.golden_quotes.length ?? 0;
  const weakSignalCount = curationResult?.aggregated_analysis.opinion_spectrum.weak_signals.length ?? 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <div className="relative flex max-h-[88vh] w-full max-w-7xl flex-col overflow-hidden rounded-[28px] border border-ink/10 bg-paper shadow-2xl">
        <div className="flex-shrink-0 border-b border-ink/10 px-6 py-5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1 min-w-0">
              <div className="text-[11px] uppercase tracking-[0.18em] text-brick/60">Topic Workspace</div>
              <h2 className="mt-1 text-xl font-bold text-ink leading-tight">选题工作台</h2>
              <p className="mt-2 text-sm leading-relaxed text-ink/60">
                把聚合分析、候选选题和单个选题详情放进一个大视图里，需要展开阅读时再打开，不继续挤占写作工作区。
              </p>
            </div>
            <button onClick={onClose} className="p-2 rounded-lg hover:bg-ink/5 text-ink/40 hover:text-ink/70 transition-colors flex-shrink-0">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
        <div className="grid min-h-0 flex-1 lg:grid-cols-[320px,1fr]">
          <aside className="min-h-0 overflow-y-auto border-b border-ink/8 bg-[#f6f3ee] p-4 lg:border-b-0 lg:border-r dark:bg-white/[0.02]">
            <div className="space-y-4">
              <div className="rounded-2xl border border-ink/8 bg-paper/90 p-4 shadow-sm">
                <div className="flex items-center gap-2">
                  <button onClick={onPrevRun} disabled={runIndex === 0} className="p-1 rounded hover:bg-ink/5 disabled:opacity-30 transition-colors">
                    <ChevronLeft className="w-4 h-4 text-ink/60" />
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] uppercase tracking-[0.16em] text-ink/35">聚合分析批次</div>
                    <div className="mt-1 text-sm font-medium text-ink truncate">{currentRun?.preview_topics?.[0] ?? '未命名分析'}</div>
                    <div className="mt-1 text-xs text-ink/45">
                      {runIndex + 1} / {totalRuns} · {currentRun?.article_count ?? 0} 篇 · {currentRun?.created_at ? new Date(currentRun.created_at).toLocaleDateString() : '-'}
                    </div>
                  </div>
                  <button onClick={onNextRun} disabled={runIndex >= totalRuns - 1} className="p-1 rounded hover:bg-ink/5 disabled:opacity-30 transition-colors">
                    <ChevronRight className="w-4 h-4 text-ink/60" />
                  </button>
                </div>
              </div>

              {runLoading || !curationResult ? (
                <div className="flex items-center justify-center py-10">
                  <LoaderCircle className="h-5 w-5 animate-spin text-brick" />
                </div>
              ) : (
                <div className="rounded-2xl border border-ink/8 bg-paper/90 p-3 shadow-sm">
                  <div className="mb-3 flex items-center justify-between">
                    <div className="text-sm font-medium text-ink">候选选题</div>
                    <div className="text-[11px] text-ink/40">{availableTopics.length} 个</div>
                  </div>
                  <div className="space-y-2">
                    {availableTopics.map((topic) => {
                      const selected = topic.id === activeTopic?.id;
                      return (
                        <button
                          key={topic.id}
                          type="button"
                          onClick={() => onSelectTopic(topic.id)}
                          className={`w-full rounded-2xl border p-3 text-left transition-colors ${
                            selected
                              ? 'border-brick bg-brick/6 ring-1 ring-brick/15'
                              : 'border-ink/8 bg-paper hover:border-ink/15 hover:bg-ink/[0.02]'
                          }`}
                        >
                          <div className="flex items-start gap-2">
                            <div className={`mt-1 h-3.5 w-3.5 rounded-full border-2 ${selected ? 'border-brick bg-brick' : 'border-ink/20'}`} />
                            <div className="min-w-0 flex-1">
                              <div className="text-sm font-medium leading-5 text-ink">{topic.title}</div>
                              <div className="mt-1 line-clamp-2 text-xs leading-5 text-ink/50">{topic.core_message}</div>
                              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                <span className="badge bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300 text-[10px]">{topic.source_type}</span>
                                <span className="badge bg-ink/5 text-ink/60 text-[10px]">{topic.priority || '待判断'}</span>
                              </div>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </aside>

          <div className="min-h-0 overflow-y-auto px-6 py-5">
            {runLoading || !curationResult ? (
              <div className="flex items-center justify-center py-16">
                <LoaderCircle className="h-6 w-6 animate-spin text-brick" />
              </div>
            ) : activeTopic ? (
              <div className="space-y-5">
                <div className="grid gap-3 md:grid-cols-4">
                  <TopicMetricCard label="关联文章" value={String(activeTopic.related_article_ids.length)} hint="当前选题引用文章" />
                  <TopicMetricCard label="主题簇" value={String(themeClusterCount)} hint="本批次聚合主题" />
                  <TopicMetricCard label="金句" value={String(quoteCount)} hint="可直接借用材料" />
                  <TopicMetricCard label="弱信号" value={String(weakSignalCount)} hint="潜在线索补充" />
                </div>

                <div className="rounded-3xl border border-brick/15 bg-brick/5 p-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] uppercase tracking-[0.18em] text-brick/70">当前选题</div>
                      <h3 className="mt-1 text-2xl font-semibold leading-tight text-ink">{activeTopic.title}</h3>
                      <p className="mt-3 max-w-4xl text-sm leading-7 text-ink/65">{activeTopic.core_message}</p>
                    </div>
                    <button
                      type="button"
                      onClick={onClose}
                      className="rounded-full bg-paper px-4 py-2 text-sm font-medium text-brick shadow-sm transition-colors hover:bg-paper/90"
                    >
                      使用当前选题继续写作
                    </button>
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <span className="badge bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">{activeTopic.source_type}</span>
                    <span className="badge bg-purple-50 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300">{activeTopic.target_platform}</span>
                    <span className="badge bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">难度 {activeTopic.difficulty}/5</span>
                    {activeTopic.short_video_friendly ? <span className="badge bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">短视频友好</span> : null}
                    <span className="badge bg-ink/5 text-ink/60">{activeTopic.priority}</span>
                  </div>
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                  <OverviewListCard
                    title="聚合主题簇"
                    items={curationResult.aggregated_analysis.theme_clusters.map((cluster) => `${cluster.name}｜${cluster.description}`)}
                    emptyText="暂无主题簇"
                  />
                  <OverviewListCard
                    title="争议与盲区"
                    items={[
                      ...curationResult.aggregated_analysis.opinion_spectrum.blind_spots,
                      ...curationResult.aggregated_analysis.opinion_spectrum.controversy.map((item) => `${item.topic}｜正方：${item.side_a}｜反方：${item.side_b}`),
                    ]}
                    emptyText="暂无争议点"
                  />
                </div>

                <TopicDetailPanel topic={activeTopic} articleMap={articleMap} />
              </div>
            ) : (
              <EmptyState
                icon={<FileText className="w-10 h-10 text-ink/25" />}
                title="暂无可查看选题"
                hint="切换聚合分析批次或重新生成选题后再查看。"
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function TopicMetricCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-2xl border border-ink/8 bg-paper/80 px-4 py-3 shadow-sm">
      <div className="text-[11px] uppercase tracking-[0.16em] text-ink/35">{label}</div>
      <div className="mt-2 text-2xl font-semibold leading-none text-ink">{value}</div>
      <div className="mt-2 text-xs text-ink/45">{hint}</div>
    </div>
  );
}

function OverviewListCard({
  title,
  items,
  emptyText,
}: {
  title: string;
  items: string[];
  emptyText: string;
}) {
  return (
    <div className="rounded-2xl border border-ink/8 bg-paper/80 p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-[0.16em] text-ink/40">{title}</div>
      {items.length > 0 ? (
        <div className="mt-3 space-y-2">
          {items.slice(0, 6).map((item, index) => (
            <div key={`${title}-${index}`} className="rounded-xl bg-ink/[0.02] px-3 py-2 text-sm leading-6 text-ink/72">
              {item}
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-3 text-sm text-ink/40">{emptyText}</div>
      )}
    </div>
  );
}

function TopicDetailPanel({
  topic,
  articleMap,
}: {
  topic: CurationAiResult['topic_ideas'][number];
  articleMap: Map<number, { title: string; source_name: string | null; score: number | null }>;
}) {
  return (
    <div className="space-y-5">
      {topic.related_article_ids.length > 0 && (
        <div className="rounded-xl bg-brick/5 border border-brick/10 p-4">
          <div className="flex items-center gap-2 mb-3">
            <ExternalLink className="w-4 h-4 text-brick" />
            <span className="text-sm font-medium text-ink">关联文章 ({topic.related_article_ids.length})</span>
          </div>
          <div className="space-y-2">
            {topic.related_article_ids.map((articleId) => {
              const art = articleMap.get(articleId);
              return (
                <Link
                  key={articleId}
                  to={`/articles/${articleId}`}
                  className="flex items-center gap-3 p-2.5 rounded-lg hover:bg-paper/80 transition-colors group"
                >
                  <span className="w-7 h-7 flex items-center justify-center rounded-full bg-brick/10 text-brick text-xs font-mono flex-shrink-0">{articleId}</span>
                  <span className="flex-1 min-w-0 text-sm text-ink group-hover:text-brick truncate">{art?.title ?? `文章 #${articleId}`}</span>
                  {art?.score != null && (
                    <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-brick/10 text-brick flex-shrink-0">⭐ {art.score.toFixed(1)}</span>
                  )}
                  <ExternalLink className="w-3.5 h-3.5 text-ink/30 group-hover:text-brick/60 flex-shrink-0" />
                </Link>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl bg-ink/[0.02] border border-ink/8 p-4 space-y-1.5">
          <div className="text-xs font-medium text-ink/45 uppercase tracking-wider">来源路径</div>
          <div className="text-sm text-ink leading-relaxed">{topic.source_detail}</div>
        </div>
        <div className="rounded-xl bg-ink/[0.02] border border-ink/8 p-4 space-y-1.5">
          <div className="text-xs font-medium text-ink/45 uppercase tracking-wider">差异化点</div>
          <div className="text-sm text-ink leading-relaxed">{topic.differentiator}</div>
        </div>
        <div className="rounded-xl bg-ink/[0.02] border border-ink/8 p-4 space-y-1.5">
          <div className="text-xs font-medium text-ink/45 uppercase tracking-wider">吸引钩子</div>
          <div className="text-sm text-ink leading-relaxed">{topic.engagement_hook}</div>
        </div>
        <div className="rounded-xl bg-ink/[0.02] border border-ink/8 p-4 space-y-1.5">
          <div className="text-xs font-medium text-ink/45 uppercase tracking-wider">优先级理由</div>
          <div className="text-sm text-ink leading-relaxed">{topic.priority_reason}</div>
        </div>
      </div>

      <div className="rounded-xl border border-ink/8 p-4 space-y-3">
        <div className="text-xs font-medium text-ink/45 uppercase tracking-wider">写作方法</div>
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <span className="text-xs text-ink/40">风格</span>
            <div className="text-sm text-ink mt-0.5">{topic.suggested_writing_approach.style}</div>
            {topic.suggested_writing_approach.reason ? (
              <div className="text-xs text-ink/50 mt-0.5">{topic.suggested_writing_approach.reason}</div>
            ) : null}
          </div>
          <div>
            <span className="text-xs text-ink/40">目标受众</span>
            <div className="text-sm text-ink mt-0.5">{topic.suggested_writing_approach.target_audience}</div>
          </div>
          {topic.suggested_writing_approach.desired_reader_reaction ? (
            <div className="md:col-span-2">
              <span className="text-xs text-ink/40">期望读者反应</span>
              <div className="text-sm text-ink mt-0.5">{topic.suggested_writing_approach.desired_reader_reaction}</div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="rounded-xl border border-ink/8 p-4 space-y-3">
        <div className="text-xs font-medium text-ink/45 uppercase tracking-wider">内容骨架</div>
        <div className="space-y-3 text-sm">
          <div className="flex gap-3">
            <span className="flex-shrink-0 w-12 text-right text-xs text-ink/40 pt-0.5">开篇</span>
            <span className="text-ink leading-relaxed">{topic.content_skeleton.opening}</span>
          </div>
          {topic.content_skeleton.body.map((b, i) => (
            <div key={i} className="flex gap-3">
              <span className="flex-shrink-0 w-12 text-right text-xs text-ink/40 pt-0.5">要点{i + 1}</span>
              <div className="text-ink leading-relaxed">
                {b.point}
                {b.method ? <span className="text-ink/50 text-xs ml-1.5">· {b.method}</span> : null}
                {b.source_ref ? <span className="text-ink/40 text-xs ml-1.5">[{b.source_ref}]</span> : null}
              </div>
            </div>
          ))}
          <div className="flex gap-3">
            <span className="flex-shrink-0 w-12 text-right text-xs text-ink/40 pt-0.5">高潮</span>
            <span className="text-ink leading-relaxed">{topic.content_skeleton.climax}</span>
          </div>
          <div className="flex gap-3">
            <span className="flex-shrink-0 w-12 text-right text-xs text-ink/40 pt-0.5">收尾</span>
            <span className="text-ink leading-relaxed">{topic.content_skeleton.closing}</span>
          </div>
        </div>
      </div>

      {topic.title_options.length > 0 ? (
        <div className="rounded-xl border border-ink/8 p-4 space-y-3">
          <div className="text-xs font-medium text-ink/45 uppercase tracking-wider">备选标题</div>
          <div className="space-y-2">
            {topic.title_options.map((opt, i) => (
              <div key={i} className="flex items-start gap-2">
                <span className="flex-shrink-0 w-5 h-5 flex items-center justify-center rounded bg-ink/5 text-[10px] text-ink/50 mt-0.5">{i + 1}</span>
                <div className="flex-1">
                  <span className="text-sm text-ink">{opt.title}</span>
                  <span className="text-xs text-ink/40 ml-2">[{opt.style}]</span>
                  {opt.why ? <div className="text-xs text-ink/50 mt-0.5">{opt.why}</div> : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
