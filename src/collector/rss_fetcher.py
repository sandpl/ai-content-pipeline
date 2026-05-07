"""RSS 抓取器：feedparser + 去重 + 增量 + 重试"""

from __future__ import annotations

import json
import threading
import time
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime

import feedparser
import requests

from src.collector.article_processor import ArticleProcessingService
from src.config import Settings
from src.logging_utils import logger
from src.storage.dao import (
    article_url_exists,
    insert_articles,
    list_active_sources,
    mark_source_fetched,
)
from src.storage.database import get_session
from src.storage.models import Article, FeedSource, RssFetchRun
from src.utils.time import now_cst


class RssFetcher:
    """RSS 采集主控"""

    def __init__(self, settings: Settings):
        self.settings = settings
        self.db_path = settings.storage.db_path
        self.timeout = settings.collector.request_timeout_seconds
        self.max_retries = settings.collector.max_retries
        self.max_per_source = settings.collector.max_articles_per_source
        self.lookback_days = settings.collector.lookback_days
        self.processor = ArticleProcessingService(settings)

    # ---------- 公共入口 ----------

    def run_once(self) -> dict:
        """抓取所有活跃订阅源一轮"""
        stats = {"sources": 0, "inserted": 0, "skipped": 0, "failed_sources": 0}
        run_id = self._create_run()
        collected_article_ids: list[int] = []

        # 在 session 关闭前提取纯数据，避免 DetachedInstanceError
        source_infos: list[tuple[int, str, str]] = []
        with get_session(self.db_path) as session:
            for s in list_active_sources(session):
                source_infos.append((s.id, s.name, s.url))

        logger.info(f"本轮待抓取订阅源数量: {len(source_infos)}")
        stats["sources"] = len(source_infos)
        self._update_run(
            run_id,
            sources_total=len(source_infos),
        )

        for src_id, src_name, src_url in source_infos:
            try:
                inserted, article_ids = self._fetch_one_source(src_id, src_name, src_url)
                stats["inserted"] += inserted
                collected_article_ids.extend(article_ids)
            except Exception as e:
                logger.exception(f"订阅源抓取失败: {src_name} ({src_url}) - {e}")
                stats["failed_sources"] += 1
                with get_session(self.db_path) as session:
                    mark_source_fetched(session, src_id, success=False)
            finally:
                self._update_run(
                    run_id,
                    processed_sources=min(stats["sources"], stats.get("processed_sources", 0) + 1),
                    inserted_articles=stats["inserted"],
                    failed_sources=stats["failed_sources"],
                    article_ids=collected_article_ids,
                )
                stats["processed_sources"] = min(
                    stats["sources"],
                    stats.get("processed_sources", 0) + 1,
                )

        logger.info(
            f"本轮抓取完成: 源={stats['sources']}, 新增文章={stats['inserted']}, "
            f"失败源={stats['failed_sources']}"
        )
        self._update_run(
            run_id,
            status="completed",
            processed_sources=stats.get("processed_sources", stats["sources"]),
            inserted_articles=stats["inserted"],
            failed_sources=stats["failed_sources"],
            article_ids=collected_article_ids,
            finished_at=now_cst(),
        )
        stats["processed_sources"] = stats.get("processed_sources", stats["sources"])
        stats["run_id"] = run_id
        return stats

    def fetch_source(self, source_id: int) -> dict:
        """单独抓取指定订阅源"""
        with get_session(self.db_path) as session:
            src = session.get(FeedSource, source_id)
            if src is None:
                return {"sources": 0, "inserted": 0, "skipped": 0, "failed_sources": 1}
            src_name, src_url = src.name, src.url

        stats: dict = {"sources": 1, "inserted": 0, "skipped": 0, "failed_sources": 0}
        try:
            inserted, _article_ids = self._fetch_one_source(source_id, src_name, src_url)
            stats["inserted"] = inserted
        except Exception as e:
            logger.exception(f"单源抓取失败: {src_name} - {e}")
            stats["failed_sources"] = 1
            with get_session(self.db_path) as session:
                mark_source_fetched(session, source_id, success=False)
        return stats

    # ---------- 单源抓取 ----------

    def _fetch_one_source(self, source_id: int, source_name: str, source_url: str) -> tuple[int, list[int]]:
        logger.debug(f"抓取中: {source_name} - {source_url}")
        raw = self._download_with_retry(source_url)
        if raw is None:
            with get_session(self.db_path) as session:
                mark_source_fetched(session, source_id, success=False)
            return 0, []

        parsed = feedparser.parse(raw)
        if parsed.bozo and not parsed.entries:
            logger.warning(f"Feed 解析失败: {source_name} - {parsed.bozo_exception}")
            with get_session(self.db_path) as session:
                mark_source_fetched(session, source_id, success=False)
            return 0, []

        cutoff = now_cst() - timedelta(days=self.lookback_days)
        new_articles: list[Article] = []
        use_summary_as_content = self._should_use_summary_as_content(source_url)

        for entry in parsed.entries[: self.max_per_source]:
            url = (entry.get("link") or "").strip()
            title = (entry.get("title") or "").strip()
            if not url or not title:
                continue

            published_at = self._parse_published(entry)
            if published_at and published_at < cutoff:
                continue

            with get_session(self.db_path) as session:
                if article_url_exists(session, url):
                    continue

            summary = entry.get("summary") or entry.get("description") or ""
            content_html = ""
            if entry.get("content"):
                try:
                    content_html = entry.content[0].get("value", "")
                except (IndexError, AttributeError):
                    pass
            if use_summary_as_content and summary:
                content_html = summary
                summary = ""

            author = entry.get("author") or None

            # 播客专属：从 enclosure 提取音频 URL
            audio_url = None
            audio_duration = None
            cover_image_url = None

            enclosures = entry.get("enclosures") or []
            for enc in enclosures:
                if enc.get("type", "").startswith("audio/"):
                    audio_url = enc.get("href")
                    break

            # iTunes 扩展字段
            if "itunes_duration" in entry:
                audio_duration = entry.itunes_duration
            if entry.get("image"):
                cover_image_url = entry.image.get("href")

            new_articles.append(
                Article(
                    source_id=source_id,
                    title=title[:1000],
                    url=url,
                    summary=summary or None,
                    content=content_html or None,
                    author=author,
                    published_at=published_at,
                    audio_url=audio_url,
                    audio_duration=audio_duration,
                    cover_image_url=cover_image_url,
                )
            )

        inserted = 0
        new_article_ids: list[int] = []
        if new_articles:
            with get_session(self.db_path) as session:
                inserted, new_article_ids = insert_articles(session, new_articles)

        with get_session(self.db_path) as session:
            mark_source_fetched(session, source_id, success=True)

        if inserted > 0:
            logger.info(f"  ↳ {source_name}: 新增 {inserted} 篇")
            # 启动后台线程执行文章后处理
            thread = threading.Thread(
                target=self._process_articles_background,
                args=(new_article_ids,),
                daemon=True,
            )
            thread.start()
        return inserted, new_article_ids

    # ---------- 工具方法 ----------

    def _process_articles_background(self, article_ids: list[int]) -> None:
        self.processor.process_articles(article_ids)

    def _create_run(self) -> int:
        with get_session(self.db_path) as session:
            run = RssFetchRun()
            session.add(run)
            session.flush()
            return run.id

    def _update_run(
        self,
        run_id: int,
        *,
        status: str | None = None,
        sources_total: int | None = None,
        processed_sources: int | None = None,
        inserted_articles: int | None = None,
        failed_sources: int | None = None,
        article_ids: list[int] | None = None,
        finished_at: datetime | None = None,
    ) -> None:
        with get_session(self.db_path) as session:
            run = session.get(RssFetchRun, run_id)
            if run is None:
                return
            if status is not None:
                run.status = status
            if sources_total is not None:
                run.sources_total = sources_total
            if processed_sources is not None:
                run.processed_sources = processed_sources
            if inserted_articles is not None:
                run.inserted_articles = inserted_articles
            if failed_sources is not None:
                run.failed_sources = failed_sources
            if article_ids is not None:
                run.article_ids = json.dumps(article_ids, ensure_ascii=False)
            if finished_at is not None:
                run.finished_at = finished_at

    def _download_with_retry(self, url: str) -> bytes | None:
        headers = {
            "User-Agent": "Mozilla/5.0 (ai-content-pipeline/0.1) Feed Fetcher",
        }
        for attempt in range(1, self.max_retries + 1):
            try:
                resp = requests.get(url, timeout=self.timeout, headers=headers)
                resp.raise_for_status()
                return resp.content
            except requests.RequestException as e:
                logger.warning(f"下载失败({attempt}/{self.max_retries}) {url}: {e}")
                if attempt < self.max_retries:
                    time.sleep(1.5 * attempt)
        return None

    @staticmethod
    def _should_use_summary_as_content(source_url: str) -> bool:
        return "api.xgo.ing/" in source_url

    @staticmethod
    def _parse_published(entry) -> datetime | None:
        from src.utils.time import utc_to_cst
        # feedparser 已解析的结构化时间（published_parsed 是 UTC struct_time）
        for key in ("published_parsed", "updated_parsed"):
            tm = entry.get(key)
            if tm:
                try:
                    dt_utc = datetime(*tm[:6], tzinfo=UTC)
                    return utc_to_cst(dt_utc)
                except (TypeError, ValueError):
                    pass
        # 字符串兜底
        for key in ("published", "updated"):
            raw = entry.get(key)
            if raw:
                try:
                    dt = parsedate_to_datetime(raw)
                    return utc_to_cst(dt)
                except (TypeError, ValueError):
                    pass
        return None
