"""YouTube URL 识别与 video_id 提取工具"""

from __future__ import annotations

import re
from urllib.parse import parse_qs, urlparse

_YT_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
}

_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")


def is_youtube_url(url: str) -> bool:
    """判断 URL 是否为 YouTube 视频链接"""
    if not url:
        return False
    try:
        parsed = urlparse(url)
    except (ValueError, TypeError):
        return False
    host = (parsed.hostname or "").lower()
    if host not in _YT_HOSTS:
        return False
    return extract_video_id(url) is not None


def get_youtube_kind(url: str) -> str | None:
    """返回 YouTube 链接类型：short / video / live"""
    if not url:
        return None
    try:
        parsed = urlparse(url)
    except (ValueError, TypeError):
        return None

    host = (parsed.hostname or "").lower()
    if host not in _YT_HOSTS:
        return None

    if host == "youtu.be":
        return "video" if extract_video_id(url) else None

    path_parts = [p for p in parsed.path.split("/") if p]
    if path_parts:
        if path_parts[0] == "shorts":
            return "short" if extract_video_id(url) else None
        if path_parts[0] == "live":
            return "live" if extract_video_id(url) else None

    return "video" if extract_video_id(url) else None


def extract_video_id(url: str) -> str | None:
    """从 YouTube URL 提取 11 位 video_id

    支持的形式：
    - https://www.youtube.com/watch?v=VIDEOID
    - https://youtu.be/VIDEOID
    - https://www.youtube.com/shorts/VIDEOID
    - https://www.youtube.com/embed/VIDEOID
    - https://www.youtube.com/v/VIDEOID
    """
    if not url:
        return None
    try:
        parsed = urlparse(url)
    except (ValueError, TypeError):
        return None

    host = (parsed.hostname or "").lower()
    if host not in _YT_HOSTS:
        return None

    if host == "youtu.be":
        candidate = parsed.path.lstrip("/").split("/")[0]
        return candidate if _VIDEO_ID_RE.match(candidate) else None

    qs = parse_qs(parsed.query)
    if "v" in qs and qs["v"]:
        candidate = qs["v"][0]
        if _VIDEO_ID_RE.match(candidate):
            return candidate

    path_parts = [p for p in parsed.path.split("/") if p]
    if len(path_parts) >= 2 and path_parts[0] in {"shorts", "embed", "v", "live"}:
        candidate = path_parts[1]
        if _VIDEO_ID_RE.match(candidate):
            return candidate

    return None
