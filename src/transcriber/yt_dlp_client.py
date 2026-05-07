"""yt-dlp 封装：下载 YouTube 字幕"""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

from src.logging_utils import logger


@dataclass
class SubtitleResult:
    """字幕下载结果"""

    success: bool
    video_id: str
    lang: str | None = None
    is_auto: bool = False
    raw_text: str | None = None
    ext: str | None = None
    error: str | None = None


class YtDlpError(RuntimeError):
    pass


class YtDlpClient:
    def __init__(
        self,
        yt_dlp_path: str = "yt-dlp",
        timeout: int = 120,
        cookies_from_browser: str | None = None,
        cookies_file: str | None = None,
    ):
        self.yt_dlp_path = yt_dlp_path
        self.timeout = timeout
        self.cookies_from_browser = cookies_from_browser
        self.cookies_file = cookies_file

    def _cookies_args(self) -> list[str]:
        """构造 cookies 相关的命令行参数（cookies_file 优先）"""
        if self.cookies_file:
            return ["--cookies", self.cookies_file]
        if self.cookies_from_browser:
            return ["--cookies-from-browser", self.cookies_from_browser]
        return []

    # ---------- 字幕清单查询 ----------

    def list_subtitles(self, video_url: str) -> dict:
        """返回 yt-dlp --dump-single-json 中的 subtitles / automatic_captions 字段"""
        cmd = [
            self.yt_dlp_path,
            "--skip-download",
            "--dump-single-json",
            "--no-warnings",
            *self._cookies_args(),
            video_url,
        ]
        logger.debug(f"yt-dlp 查询字幕清单: {video_url}")
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=self.timeout,
                check=False,
            )
        except FileNotFoundError as e:
            raise YtDlpError(f"未找到 yt-dlp 可执行文件：{self.yt_dlp_path}") from e
        except subprocess.TimeoutExpired as e:
            raise YtDlpError(f"yt-dlp 查询超时：{video_url}") from e

        if proc.returncode != 0:
            raise YtDlpError(f"yt-dlp 查询失败: {proc.stderr.strip()[:500]}")

        try:
            data = json.loads(proc.stdout or "{}")
        except json.JSONDecodeError as e:
            raise YtDlpError(f"yt-dlp 输出非 JSON: {e}") from e

        return {
            "subtitles": data.get("subtitles") or {},
            "automatic_captions": data.get("automatic_captions") or {},
            "title": data.get("title"),
            "channel": data.get("channel") or data.get("uploader"),
            "channel_id": data.get("channel_id") or data.get("uploader_id"),
            "upload_date": data.get("upload_date"),
        }

    # ---------- 字幕下载 ----------

    def download_subtitle(
        self,
        video_url: str,
        video_id: str,
        lang: str,
        use_auto: bool,
    ) -> tuple[str, str] | None:
        """下载单一语言字幕，返回 (raw_text, ext)，失败返回 None"""
        with tempfile.TemporaryDirectory(prefix="ytsub_") as tmpdir:
            tmp_path = Path(tmpdir)
            out_tmpl = str(tmp_path / "%(id)s.%(ext)s")
            cmd = [
                self.yt_dlp_path,
                "--skip-download",
                "--no-warnings",
                "--sub-langs",
                lang,
                "--sub-format",
                "vtt/srt/best",
                "--output",
                out_tmpl,
                *self._cookies_args(),
            ]
            cmd.append("--write-auto-subs" if use_auto else "--write-subs")
            cmd.append(video_url)

            logger.debug(
                f"yt-dlp 下载字幕: video={video_id}, lang={lang}, auto={use_auto}"
            )
            try:
                proc = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    timeout=self.timeout,
                    check=False,
                )
            except subprocess.TimeoutExpired:
                logger.warning(f"字幕下载超时: {video_id} ({lang})")
                return None

            if proc.returncode != 0:
                logger.warning(
                    f"字幕下载失败: {video_id} ({lang}) - {proc.stderr.strip()[:200]}"
                )
                return None

            # 查找下载的字幕文件
            for f in tmp_path.iterdir():
                if f.suffix.lower() in {".vtt", ".srt"}:
                    try:
                        return f.read_text(encoding="utf-8"), f.suffix.lstrip(".")
                    except UnicodeDecodeError:
                        return f.read_text(encoding="utf-8", errors="ignore"), f.suffix.lstrip(".")
            return None

    @staticmethod
    def is_available(yt_dlp_path: str = "yt-dlp") -> bool:
        return shutil.which(yt_dlp_path) is not None
