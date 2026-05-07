"""转写主服务：按 provider 抽象编排 YouTube 字幕和音频转写"""

from __future__ import annotations

from pathlib import Path

from sqlalchemy import select

from src.config import Settings
from src.logging_utils import logger
from src.storage.database import get_session
from src.storage.models import Article
from src.transcriber.providers import (
    GroqWhisperAudioProvider,
    TranscriptProvider,
    TranscriptUnavailableError,
    VolcengineAudioProvider,
    YouTubeSubtitleProvider,
)
from src.transcriber.youtube_utils import is_youtube_url
from src.utils.time import now_cst


class TranscriberService:
    """统一转写服务，内部通过 provider 注册表分发"""

    def __init__(self, settings: Settings):
        self.settings = settings
        self.db_path = settings.storage.db_path
        self.transcript_dir = Path(settings.storage.transcript_dir)
        self.providers: list[TranscriptProvider] = [
            YouTubeSubtitleProvider(
                yt_dlp_path=settings.youtube.yt_dlp_path,
                timeout=settings.youtube.download_timeout_seconds,
                languages=settings.youtube.subtitle_languages,
                allow_auto=settings.youtube.allow_auto_captions,
                cookies_from_browser=settings.youtube.cookies_from_browser,
                cookies_file=settings.youtube.cookies_file,
            ),
            GroqWhisperAudioProvider(
                enabled=settings.groq_whisper.enable,
                api_key=settings.groq_whisper.api_key,
                base_url=settings.groq_whisper.base_url,
                model=settings.groq_whisper.model,
                language=settings.groq_whisper.language,
                request_timeout_seconds=settings.groq_whisper.request_timeout_seconds,
                ffmpeg_path=settings.groq_whisper.ffmpeg_path,
                max_upload_size_mb=settings.groq_whisper.max_upload_size_mb,
                chunk_seconds=settings.groq_whisper.chunk_seconds,
                target_sample_rate=settings.groq_whisper.target_sample_rate,
                target_audio_bitrate_kbps=settings.groq_whisper.target_audio_bitrate_kbps,
                transcript_dir=settings.storage.transcript_dir,
            ),
            VolcengineAudioProvider(
                enabled=settings.volcengine_asr.enable,
                app_key=settings.volcengine_asr.app_key,
                access_key=settings.volcengine_asr.access_key,
                secret_key=settings.volcengine_asr.secret_key,
                submit_endpoint=settings.volcengine_asr.submit_endpoint,
                query_endpoint=settings.volcengine_asr.query_endpoint,
                resource_id=settings.volcengine_asr.resource_id,
                model_name=settings.volcengine_asr.model_name,
                uid=settings.volcengine_asr.uid,
                language=settings.volcengine_asr.language,
                request_timeout_seconds=settings.volcengine_asr.request_timeout_seconds,
                query_interval_seconds=settings.volcengine_asr.query_interval_seconds,
                query_timeout_seconds=settings.volcengine_asr.query_timeout_seconds,
            ),
        ]

    # ---------- 对外入口 ----------

    def run_once(self, limit: int | None = None) -> dict:
        """扫描待转写文章，按 provider 自动分发"""
        stats = {"scanned": 0, "success": 0, "no_transcript": 0, "failed": 0, "unsupported": 0}

        pending = self._list_pending_articles(limit)
        logger.info(f"待转写文章数: {len(pending)}")

        for art_id in pending:
            stats["scanned"] += 1
            result = self.process_article(art_id)
            if result == "ok":
                stats["success"] += 1
            elif result == "no_transcript":
                stats["no_transcript"] += 1
            elif result == "unsupported":
                stats["unsupported"] += 1
            else:
                stats["failed"] += 1

        logger.info(
            f"转写完成: 扫描={stats['scanned']}, 成功={stats['success']}, "
            f"无结果={stats['no_transcript']}, 失败={stats['failed']}, 不支持={stats['unsupported']}"
        )
        return stats

    # ---------- 内部实现 ----------

    def _list_pending_articles(self, limit: int | None) -> list[int]:
        """查找尚未完成转写且仍可重试的文章"""
        with get_session(self.db_path) as session:
            stmt = (
                select(Article.id)
                .where(Article.has_transcript.is_(False))
                .where(Article.transcript_attempts < 3)
                .where(Article.transcript_status != "processing")
                .where(
                    Article.audio_url.is_not(None)
                    | Article.url.like("%youtube.com%")
                    | Article.url.like("%youtu.be%")
                )
                .order_by(Article.fetched_at.desc())
            )
            if limit:
                stmt = stmt.limit(limit)
            return [row[0] for row in session.execute(stmt).all()]

    def process_article(self, article_id: int, *, mark_started: bool = True) -> str:
        with get_session(self.db_path) as session:
            art = session.get(Article, article_id)
            if not art:
                return "failed"
            provider = self._pick_provider(art)
            if provider is None:
                art.transcript_status = "unsupported"
                art.transcript_error = "当前文章类型暂不支持自动补字幕/转写"
                art.transcript_finished_at = now_cst()
                return "unsupported"
            if mark_started:
                art.transcript_attempts += 1
                art.transcript_status = "processing"
                art.transcript_error = None
                art.transcript_started_at = now_cst()
                art.transcript_finished_at = None
            article_snapshot = {
                "id": art.id,
                "url": art.url,
                "title": art.title,
                "audio_url": art.audio_url,
            }

        logger.info(
            f"开始转写 article_id={article_snapshot['id']} provider={provider.name} url={article_snapshot['url']}"
        )

        try:
            with get_session(self.db_path) as session:
                art = session.get(Article, article_id)
                if not art:
                    return "failed"
                result = provider.transcribe(art)
                saved_path = self._save_transcript(
                    result.storage_group,
                    result.file_stem,
                    result.text,
                )
                art.has_transcript = True
                art.transcript_path = str(saved_path)
                art.transcript_lang = result.lang
                art.transcript_is_auto = result.is_auto
                art.transcript_fetched_at = now_cst()
                art.transcript_status = "ready"
                art.transcript_error = None
                art.transcript_finished_at = now_cst()
                if self._should_replace_content_with_transcript(art):
                    art.content = result.text
            logger.info(
                f"转写成功 article_id={article_id} provider={provider.name} chars={len(result.text)}"
            )
            return "ok"
        except TranscriptUnavailableError as exc:
            with get_session(self.db_path) as session:
                art = session.get(Article, article_id)
                if art:
                    art.transcript_status = "unavailable"
                    art.transcript_error = str(exc)
                    art.transcript_finished_at = now_cst()
            logger.info(f"无可用转写 article_id={article_id} provider={provider.name}: {exc}")
            return "no_transcript"
        except Exception as exc:
            with get_session(self.db_path) as session:
                art = session.get(Article, article_id)
                if art:
                    art.transcript_status = "failed"
                    art.transcript_error = str(exc)
                    art.transcript_finished_at = now_cst()
            logger.warning(f"转写失败 article_id={article_id} provider={provider.name}: {exc}")
            return "failed"

    def _pick_provider(self, article: Article) -> TranscriptProvider | None:
        for provider in self.providers:
            if provider.supports(article):
                return provider
        return None

    @staticmethod
    def _should_replace_content_with_transcript(article: Article) -> bool:
        if not article.content:
            return True
        return bool(article.audio_url) or is_youtube_url(article.url)

    def _save_transcript(self, channel_id: str, video_id: str, text: str) -> Path:
        """按 channel_id/YYYYMM/video_id.txt 归档"""
        ym = now_cst().strftime("%Y%m")
        out_dir = self.transcript_dir / channel_id / ym
        out_dir.mkdir(parents=True, exist_ok=True)
        out_file = out_dir / f"{video_id}.txt"
        out_file.write_text(text, encoding="utf-8")
        return out_file
