from __future__ import annotations

import subprocess
import tempfile
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlparse

import requests

_XIAOYUZHOU_HOSTS = {"www.xiaoyuzhoufm.com", "xiaoyuzhoufm.com"}


class GroqWhisperError(RuntimeError):
    pass


@dataclass
class GroqWhisperResult:
    text: str
    lang: str | None = None
    total_chunks: int = 1
    resumed_chunks: int = 0


def is_xiaoyuzhou_episode_url(url: str | None) -> bool:
    if not url:
        return False
    parsed = urlparse(url)
    return (parsed.hostname or "").lower() in _XIAOYUZHOU_HOSTS and "/episode/" in parsed.path


class GroqWhisperClient:
    REQUEST_RETRY_COUNT = 3
    REQUEST_RETRY_INTERVAL_SECONDS = 30

    def __init__(
        self,
        *,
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
    ) -> None:
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.language = language
        self.request_timeout_seconds = request_timeout_seconds
        self.ffmpeg_path = ffmpeg_path
        self.max_upload_size_bytes = max_upload_size_mb * 1024 * 1024
        self.chunk_seconds = chunk_seconds
        self.target_sample_rate = target_sample_rate
        self.target_audio_bitrate_kbps = target_audio_bitrate_kbps

    def is_enabled(self) -> bool:
        value = self.api_key.strip()
        return bool(value) and not (value.startswith("${") and value.endswith("}"))

    def transcribe_url(
        self,
        audio_url: str,
        *,
        language: str | None = None,
        resume_completed_chunks: int = 0,
        resume_text: str = "",
        progress_callback: Callable[[int, int, str, str | None], None] | None = None,
    ) -> GroqWhisperResult:
        if not self.is_enabled():
            raise GroqWhisperError("Groq Whisper 未配置 `GROQ_API_KEY`")

        final_language = language or self.language
        with tempfile.TemporaryDirectory(prefix="groq_whisper_") as temp_dir:
            temp_dir_path = Path(temp_dir)
            audio_path = self._download_audio(audio_url, temp_dir_path)
            chunk_paths = self._prepare_upload_chunks(audio_path, temp_dir_path)
            total_chunks = len(chunk_paths)
            if total_chunks == 0:
                raise GroqWhisperError("未找到可转写的音频分片")
            if resume_completed_chunks >= total_chunks:
                text = resume_text.strip()
                if not text:
                    raise GroqWhisperError("断点恢复状态异常：缺少已保存的转写内容")
                return GroqWhisperResult(
                    text=text,
                    lang=final_language,
                    total_chunks=total_chunks,
                    resumed_chunks=resume_completed_chunks,
                )

            parts: list[str] = [resume_text.strip()] if resume_text.strip() else []
            detected_language = final_language
            for index, chunk_path in enumerate(chunk_paths):
                if index < resume_completed_chunks:
                    continue
                result = self._transcribe_file(chunk_path, final_language)
                if result.text:
                    parts.append(result.text)
                if result.lang:
                    detected_language = result.lang
                merged_text = "\n\n".join(part for part in parts if part.strip()).strip()
                if progress_callback is not None:
                    progress_callback(index + 1, total_chunks, merged_text, detected_language)

            text = "\n\n".join(part for part in parts if part.strip()).strip()
            if not text:
                raise GroqWhisperError("Groq Whisper 转写为空")
            return GroqWhisperResult(
                text=text,
                lang=detected_language,
                total_chunks=total_chunks,
                resumed_chunks=resume_completed_chunks,
            )

    def _download_audio(self, audio_url: str, temp_dir: Path) -> Path:
        suffix = Path(urlparse(audio_url).path).suffix or ".mp3"
        out_path = temp_dir / f"source{suffix}"
        try:
            with requests.get(audio_url, stream=True, timeout=self.request_timeout_seconds) as resp:
                resp.raise_for_status()
                with out_path.open("wb") as tmp:
                    for chunk in resp.iter_content(chunk_size=1024 * 1024):
                        if chunk:
                            tmp.write(chunk)
                return out_path
        except requests.RequestException as exc:
            raise GroqWhisperError(f"下载音频失败: {audio_url}") from exc

    def _prepare_upload_chunks(self, audio_path: Path, temp_dir: Path) -> list[Path]:
        if audio_path.stat().st_size <= self.max_upload_size_bytes:
            return [audio_path]

        chunk_dir = temp_dir / "chunks"
        chunk_dir.mkdir(parents=True, exist_ok=True)
        output_pattern = str(chunk_dir / "chunk_%03d.mp3")
        command = [
            self.ffmpeg_path,
            "-y",
            "-i",
            str(audio_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            str(self.target_sample_rate),
            "-b:a",
            f"{self.target_audio_bitrate_kbps}k",
            "-f",
            "segment",
            "-segment_time",
            str(self.chunk_seconds),
            output_pattern,
        ]
        try:
            proc = subprocess.run(
                command,
                capture_output=True,
                text=True,
                timeout=self.request_timeout_seconds,
                check=False,
            )
        except FileNotFoundError as exc:
            raise GroqWhisperError(
                f"未找到 ffmpeg 可执行文件：{self.ffmpeg_path}"
            ) from exc
        except subprocess.TimeoutExpired as exc:
            raise GroqWhisperError("ffmpeg 切片超时") from exc

        if proc.returncode != 0:
            stderr = (proc.stderr or proc.stdout or "").strip()
            raise GroqWhisperError(f"ffmpeg 切片失败: {stderr[:500]}")

        chunk_paths = sorted(chunk_dir.glob("chunk_*.mp3"))
        if not chunk_paths:
            raise GroqWhisperError("ffmpeg 切片后未生成任何音频分片")
        oversized = [path.name for path in chunk_paths if path.stat().st_size > self.max_upload_size_bytes]
        if oversized:
            raise GroqWhisperError(
                f"存在超过上传限制的分片，请减小 chunk_seconds 或 bitrate: {', '.join(oversized[:5])}"
            )
        return chunk_paths

    def _transcribe_file(self, audio_path: Path, language: str | None) -> GroqWhisperResult:
        last_error: requests.RequestException | None = None
        total_attempts = 1 + self.REQUEST_RETRY_COUNT
        for attempt in range(1, total_attempts + 1):
            try:
                with audio_path.open("rb") as audio_file:
                    files = {
                        "file": (audio_path.name, audio_file, "application/octet-stream"),
                    }
                    data = {
                        "model": self.model,
                        "response_format": "verbose_json",
                    }
                    if language:
                        data["language"] = language
                    response = requests.post(
                        f"{self.base_url}/audio/transcriptions",
                        headers={"Authorization": f"Bearer {self.api_key}"},
                        data=data,
                        files=files,
                        timeout=self.request_timeout_seconds,
                    )
                response.raise_for_status()
                break
            except requests.RequestException as exc:
                last_error = exc
                if attempt >= total_attempts:
                    raise GroqWhisperError(f"Groq Whisper 转写请求失败: {exc}") from exc
                time.sleep(self.REQUEST_RETRY_INTERVAL_SECONDS)

        if last_error is not None and "response" not in locals():
            raise GroqWhisperError(f"Groq Whisper 转写请求失败: {last_error}") from last_error

        payload = response.json()
        text = (payload.get("text") or "").strip()
        if not text:
            raise GroqWhisperError(f"Groq Whisper 分片 {audio_path.name} 转写为空")
        detected_language = (payload.get("language") or language or "").strip() or None
        return GroqWhisperResult(text=text, lang=detected_language)
