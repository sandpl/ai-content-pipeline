"""字幕文件解析：SRT / VTT → 纯文本"""

from __future__ import annotations

import re

# 时间戳行：00:00:03,000 --> 00:00:05,500  或  00:00:03.000 --> 00:00:05.500
_TIMESTAMP_RE = re.compile(
    r"^\s*\d{1,2}:\d{2}:\d{2}[,\.]\d{3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,\.]\d{3}"
)
# VTT 内联标签 <00:00:03.000><c> 等
_VTT_INLINE_TAG_RE = re.compile(r"<[^>]+>")
# HTML 实体
_TAG_RE = re.compile(r"</?[A-Za-z][^>]*>")


def parse_subtitle_to_text(raw: str, ext: str) -> str:
    """将 SRT/VTT 文本转为纯文本，去时间戳、去标签、去重复行"""
    if not raw:
        return ""
    ext = ext.lower().lstrip(".")
    lines = raw.splitlines()
    out: list[str] = []
    prev: str | None = None

    for line in lines:
        stripped = line.strip()
        if not stripped:
            continue
        # WEBVTT 头
        if stripped.upper().startswith("WEBVTT"):
            continue
        # 序号行（纯数字，SRT）
        if ext == "srt" and stripped.isdigit():
            continue
        # 时间戳行
        if _TIMESTAMP_RE.match(stripped):
            continue
        # VTT 的 NOTE/STYLE 段
        if stripped.startswith(("NOTE", "STYLE", "Kind:", "Language:")):
            continue

        # 清洗内联标签
        text_line = _VTT_INLINE_TAG_RE.sub("", stripped)
        text_line = _TAG_RE.sub("", text_line).strip()
        if not text_line:
            continue

        # 去相邻重复（自动字幕常见滚动重复）
        if text_line == prev:
            continue
        out.append(text_line)
        prev = text_line

    # 合并过短片段（短于 3 词的行尝试与上一行合并，保持段落感）
    merged: list[str] = []
    for ln in out:
        if merged and len(ln) < 40 and not ln.endswith((".", "。", "!", "?", "！", "？")):
            merged[-1] = merged[-1] + " " + ln
        else:
            merged.append(ln)

    return "\n".join(merged).strip()
