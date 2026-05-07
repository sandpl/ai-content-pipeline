from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlparse

from src.storage.models import Article
from src.transcriber.groq_whisper_client import (
    GroqWhisperClient,
    is_xiaoyuzhou_episode_url,
)
from src.transcriber.subtitle_parser import parse_subtitle_to_text
from src.transcriber.volcengine_asr_client import VolcengineAsrClient
from src.transcriber.youtube_utils import extract_video_id, is_youtube_url
from src.transcriber.yt_dlp_client import YtDlpClient
from src.utils.time import now_cst


class TranscriptUnavailableError(Exception):
    """当前 provider 无可用转写结果"""


@dataclass
class TranscriptResult:
    text: str
    lang: str | None
    is_auto: bool
    storage_group: str
    file_stem: str


class TranscriptProvider:
    name = "base"

    def supports(self, _article: Article) -> bool:
        raise NotImplementedError

    def transcribe(self, _article: Article) -> TranscriptResult:
        raise NotImplementedError


@dataclass
class GroqResumeCheckpoint:
    completed_chunks: int = 0
    total_chunks: int | None = None
    text: str = ""
    lang: str | None = None


class YouTubeSubtitleProvider(TranscriptProvider):
    name = "youtube-subtitle"

    def __init__(
        self,
        *,
        yt_dlp_path: str,
        timeout: int,
        languages: list[str],
        allow_auto: bool,
        cookies_from_browser: str | None,
        cookies_file: str | None,
    ) -> None:
        self.languages = languages
        self.allow_auto = allow_auto
        self.client = YtDlpClient(
            yt_dlp_path=yt_dlp_path,
            timeout=timeout,
            cookies_from_browser=cookies_from_browser,
            cookies_file=cookies_file,
        )

    def supports(self, article: Article) -> bool:
        return is_youtube_url(article.url)

    def transcribe(self, article: Article) -> TranscriptResult:
        video_id = extract_video_id(article.url)
        if not video_id:
            raise RuntimeError("无法解析 YouTube video_id")

        manifest = self.client.list_subtitles(article.url)
        picked = self._pick_language(manifest)
        if picked is None:
            raise TranscriptUnavailableError("视频无可用字幕")

        lang, use_auto = picked
        downloaded = self.client.download_subtitle(article.url, video_id, lang, use_auto)
        if downloaded is None:
            raise RuntimeError("字幕下载失败")

        raw_text, ext = downloaded
        plain = parse_subtitle_to_text(raw_text, ext)
        if not plain:
            raise RuntimeError("字幕解析为空")

        channel_id = manifest.get("channel_id") or "youtube"
        return TranscriptResult(
            text=plain,
            lang=lang,
            is_auto=use_auto,
            storage_group=channel_id,
            file_stem=video_id,
        )

    def _pick_language(self, manifest: dict) -> tuple[str, bool] | None:
        subs: dict = manifest.get("subtitles") or {}
        auto: dict = manifest.get("automatic_captions") or {}

        for lang in self.languages:
            if lang in subs:
                return lang, False
        for lang in self.languages:
            prefix = lang.split("-")[0]
            for key in subs:
                if key == prefix or key.split("-")[0] == prefix:
                    return key, False

        if not self.allow_auto:
            return None

        for lang in self.languages:
            if lang in auto:
                return lang, True
        for lang in self.languages:
            prefix = lang.split("-")[0]
            for key in auto:
                if key == prefix or key.split("-")[0] == prefix:
                    return key, True

        return None


class GroqWhisperAudioProvider(TranscriptProvider):
    name = "groq-whisper-audio"

    def __init__(
        self,
        *,
        enabled: bool,
        api_key: str,
        base_url: str,
        model: str,
        language: str | None,
        request_timeout_seconds: int,
        ffmpeg_path: str,
        max_upload_size_mb: int,
        chunk_seconds: int,
        target_sample_rate: int,
        target_audio_bitrate_kbps: int,
        transcript_dir: str,
    ) -> None:
        self.enabled = enabled
        self.client = GroqWhisperClient(
            api_key=api_key,
            base_url=base_url,
            model=model,
            language=language,
            request_timeout_seconds=request_timeout_seconds,
            ffmpeg_path=ffmpeg_path,
            max_upload_size_mb=max_upload_size_mb,
            chunk_seconds=chunk_seconds,
            target_sample_rate=target_sample_rate,
            target_audio_bitrate_kbps=target_audio_bitrate_kbps,
        )
        self.language = language
        self.transcript_dir = Path(transcript_dir)

    def supports(self, article: Article) -> bool:
        return (
            self.enabled
            and bool(article.audio_url)
            and is_xiaoyuzhou_episode_url(article.url)
        )

    def transcribe(self, article: Article) -> TranscriptResult:
        if not article.audio_url:
            raise TranscriptUnavailableError("文章无音频地址")
        checkpoint = self._load_checkpoint(article)
        try:
            result = self.client.transcribe_url(
                article.audio_url,
                language=self.language,
                resume_completed_chunks=checkpoint.completed_chunks,
                resume_text=checkpoint.text,
                progress_callback=lambda completed, total, text, lang: self._save_checkpoint(
                    article,
                    completed_chunks=completed,
                    total_chunks=total,
                    text=text,
                    lang=lang,
                ),
            )
        except Exception as exc:
            latest_checkpoint = self._load_checkpoint(article)
            if latest_checkpoint.completed_chunks > 0:
                total = latest_checkpoint.total_chunks or "?"
                raise RuntimeError(
                    f"{exc}（断点已保存，已完成 {latest_checkpoint.completed_chunks}/{total} 片，重试将从下一片继续）"
                ) from exc
            raise
        self._clear_checkpoint(article.id)
        host = urlparse(article.url).hostname or "podcast"
        return TranscriptResult(
            text=result.text,
            lang=result.lang,
            is_auto=False,
            storage_group=host.replace(":", "_"),
            file_stem=f"article_{article.id}",
        )

    def _checkpoint_path(self, article_id: int) -> Path:
        checkpoint_dir = self.transcript_dir / "_checkpoints"
        checkpoint_dir.mkdir(parents=True, exist_ok=True)
        return checkpoint_dir / f"groq_article_{article_id}.json"

    def _load_checkpoint(self, article: Article) -> GroqResumeCheckpoint:
        checkpoint_path = self._checkpoint_path(article.id)
        if not checkpoint_path.exists():
            return GroqResumeCheckpoint()
        try:
            payload = json.loads(checkpoint_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return GroqResumeCheckpoint()

        if payload.get("provider") != self.name:
            return GroqResumeCheckpoint()
        if payload.get("audio_url") != article.audio_url:
            return GroqResumeCheckpoint()
        if payload.get("chunk_seconds") != self.client.chunk_seconds:
            return GroqResumeCheckpoint()

        completed_chunks = int(payload.get("completed_chunks") or 0)
        total_chunks = payload.get("total_chunks")
        if total_chunks is not None:
            total_chunks = int(total_chunks)
        text = str(payload.get("text") or "").strip()
        lang = payload.get("lang")
        if completed_chunks <= 0 or not text:
            return GroqResumeCheckpoint()
        return GroqResumeCheckpoint(
            completed_chunks=completed_chunks,
            total_chunks=total_chunks,
            text=text,
            lang=lang,
        )

    def _save_checkpoint(
        self,
        article: Article,
        *,
        completed_chunks: int,
        total_chunks: int,
        text: str,
        lang: str | None,
    ) -> None:
        checkpoint_path = self._checkpoint_path(article.id)
        payload = {
            "provider": self.name,
            "article_id": article.id,
            "audio_url": article.audio_url,
            "chunk_seconds": self.client.chunk_seconds,
            "completed_chunks": completed_chunks,
            "total_chunks": total_chunks,
            "lang": lang,
            "text": text,
            "updated_at": now_cst().isoformat(),
        }
        checkpoint_path.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    def _clear_checkpoint(self, article_id: int) -> None:
        checkpoint_path = self._checkpoint_path(article_id)
        if checkpoint_path.exists():
            checkpoint_path.unlink()


class VolcengineAudioProvider(TranscriptProvider):
    name = "volcengine-audio"

    def __init__(
        self,
        *,
        enabled: bool,
        app_key: str,
        access_key: str,
        secret_key: str,
        submit_endpoint: str,
        query_endpoint: str,
        resource_id: str,
        model_name: str,
        uid: str,
        language: str | None,
        request_timeout_seconds: int,
        query_interval_seconds: float,
        query_timeout_seconds: int,
    ) -> None:
        self.enabled = enabled
        self.client = VolcengineAsrClient(
            app_key=app_key,
            access_key=access_key,
            secret_key=secret_key,
            submit_endpoint=submit_endpoint,
            query_endpoint=query_endpoint,
            resource_id=resource_id,
            model_name=model_name,
            uid=uid,
            language=language,
            request_timeout_seconds=request_timeout_seconds,
            query_interval_seconds=query_interval_seconds,
            query_timeout_seconds=query_timeout_seconds,
        )
        self.language = language

    def supports(self, article: Article) -> bool:
        return self.enabled and bool(article.audio_url) and not is_xiaoyuzhou_episode_url(article.url)

    def transcribe(self, article: Article) -> TranscriptResult:
        if not article.audio_url:
            raise TranscriptUnavailableError("文章无音频地址")
        result = self.client.transcribe_url(article.audio_url, language=self.language)
        if not result.text:
            raise RuntimeError("火山引擎转写为空")
        host = urlparse(article.url).hostname or "podcast"
        return TranscriptResult(
            text=result.text,
            lang=result.lang,
            is_auto=False,
            storage_group=host.replace(":", "_"),
            file_stem=f"article_{article.id}",
        )
