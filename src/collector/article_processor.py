from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import joinedload

from src.collector.content_fetcher import fetch_full_text
from src.config import Settings
from src.llm.article_analyzer import ArticleAnalyzer
from src.logging_utils import logger
from src.storage.dao import upsert_article_analysis
from src.storage.database import get_session
from src.storage.models import Article
from src.transcriber.transcriber import TranscriberService
from src.transcriber.youtube_utils import is_youtube_url


@dataclass
class ProcessingContext:
    article: Article
    settings: Settings
    transcriber: TranscriberService


class ArticleProcessor:
    name = "base"

    def supports(self, _ctx: ProcessingContext) -> bool:
        raise NotImplementedError

    def process(self, _ctx: ProcessingContext) -> bool:
        raise NotImplementedError


class PodcastTranscriptProcessor(ArticleProcessor):
    name = "podcast-transcript"

    def supports(self, ctx: ProcessingContext) -> bool:
        return bool(ctx.article.audio_url) and not ctx.article.has_transcript

    def process(self, ctx: ProcessingContext) -> bool:
        result = ctx.transcriber.process_article(ctx.article.id)
        return result == "ok"


class YouTubeTranscriptProcessor(ArticleProcessor):
    name = "youtube-transcript"

    def supports(self, ctx: ProcessingContext) -> bool:
        return is_youtube_url(ctx.article.url) and not ctx.article.has_transcript

    def process(self, ctx: ProcessingContext) -> bool:
        result = ctx.transcriber.process_article(ctx.article.id)
        return result == "ok"


class WebContentProcessor(ArticleProcessor):
    name = "web-content"

    def supports(self, ctx: ProcessingContext) -> bool:
        content = ctx.article.content or ""
        return len(content.strip()) < 100

    def process(self, ctx: ProcessingContext) -> bool:
        fetched = fetch_full_text(ctx.article.url)
        if not fetched or len(fetched.strip()) < 100:
            return False

        with get_session(ctx.settings.storage.db_path) as session:
            art = session.get(Article, ctx.article.id)
            if not art:
                return False
            art.content = fetched
        return True


class ArticleProcessingService:
    """文章后处理编排：优先补全正文，再统一执行 AI 分析"""

    def __init__(self, settings: Settings):
        self.settings = settings
        self.db_path = settings.storage.db_path
        self.transcriber = TranscriberService(settings)
        self.analyzer = ArticleAnalyzer(settings)
        self.processors: list[ArticleProcessor] = [
            PodcastTranscriptProcessor(),
            YouTubeTranscriptProcessor(),
            WebContentProcessor(),
        ]

    def process_articles(self, article_ids: list[int]) -> None:
        logger.info(f"文章后处理启动，共 {len(article_ids)} 篇文章")
        for article_id in article_ids:
            try:
                self.process_article(article_id)
            except Exception as exc:
                logger.error(f"文章后处理失败 article_id={article_id}: {exc}")

    def process_article(self, article_id: int) -> None:
        article = self._get_article(article_id)
        if article is None:
            logger.error(f"文章后处理：文章不存在 article_id={article_id}")
            return

        ctx = ProcessingContext(article=article, settings=self.settings, transcriber=self.transcriber)
        self._run_processors(ctx)

        article = self._get_article(article_id)
        if article is None or not self._is_analysis_body_ready(article):
            logger.info(f"正文未补全，跳过 AI 分析 article_id={article_id}")
            return

        analysis = self.analyzer.analyze(article)
        with get_session(self.db_path) as session:
            upsert_article_analysis(session, analysis)
        logger.info(f"AI 分析完成 article_id={article_id}")

    def _run_processors(self, ctx: ProcessingContext) -> None:
        for processor in self.processors:
            refreshed = self._get_article(ctx.article.id)
            if refreshed is None:
                return
            current_ctx = ProcessingContext(
                article=refreshed,
                settings=self.settings,
                transcriber=self.transcriber,
            )
            if not processor.supports(current_ctx):
                continue
            logger.info(f"执行处理器 article_id={ctx.article.id} processor={processor.name}")
            processor.process(current_ctx)

    @staticmethod
    def _is_analysis_body_ready(article: Article) -> bool:
        content = (article.content or "").strip()
        if len(content) < 100:
            return False
        if ArticleProcessingService._is_youtube_placeholder_content(content):
            return False
        if article.audio_url:
            return article.has_transcript
        if is_youtube_url(article.url):
            return article.has_transcript
        return True

    @staticmethod
    def _is_youtube_placeholder_content(content: str) -> bool:
        return len(content) <= 200 and "概要 プレスルーム 著作権" in content

    def _get_article(self, article_id: int) -> Article | None:
        with get_session(self.db_path) as session:
            stmt = (
                select(Article)
                .options(joinedload(Article.source))
                .where(Article.id == article_id)
            )
            article = session.execute(stmt).scalar_one_or_none()
            if article is not None:
                if article.source is not None:
                    session.expunge(article.source)
                session.expunge(article)
            return article
