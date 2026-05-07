"""写作页与 AI 交互的结构化日志。"""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any

from src.config.settings import Settings


def _clip_text(text: str, limit: int = 12000) -> str:
    normalized = (text or "").strip()
    if len(normalized) <= limit:
        return normalized
    return f"{normalized[:limit]}\n...[truncated]"


def _normalize_payload(value: Any) -> Any:
    if isinstance(value, str):
        return _clip_text(value)
    if isinstance(value, list):
        return [_normalize_payload(item) for item in value]
    if isinstance(value, dict):
        return {key: _normalize_payload(item) for key, item in value.items()}
    return value


def _is_scalar(value: Any) -> bool:
    return value is None or isinstance(value, (str, int, float, bool))


def _scalar_to_text(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def _render_block_text(text: str, indent: int) -> list[str]:
    prefix = " " * indent
    content = _clip_text(text)
    if not content:
        return [f"{prefix}(empty)"]
    return [f"{prefix}{line}" for line in content.splitlines()]


def _render_value(key: str, value: Any, indent: int = 0) -> list[str]:
    prefix = " " * indent

    if isinstance(value, str):
        if "\n" in value or len(value) > 120:
            return [f"{prefix}{key}: |", *_render_block_text(value, indent + 2)]
        return [f"{prefix}{key}: {value}"]

    if isinstance(value, dict):
        if not value:
            return [f"{prefix}{key}: {{}}"]
        lines = [f"{prefix}{key}:"]
        for sub_key, sub_value in value.items():
            lines.extend(_render_value(str(sub_key), sub_value, indent + 2))
        return lines

    if isinstance(value, list):
        if not value:
            return [f"{prefix}{key}: []"]
        lines = [f"{prefix}{key}:"]
        for item in value:
            item_prefix = " " * (indent + 2)
            if _is_scalar(item):
                text = _scalar_to_text(item)
                if isinstance(item, str) and ("\n" in item or len(item) > 120):
                    lines.append(f"{item_prefix}- |")
                    lines.extend(_render_block_text(text, indent + 4))
                else:
                    lines.append(f"{item_prefix}- {text}")
                continue
            if isinstance(item, dict):
                lines.append(f"{item_prefix}-")
                for sub_key, sub_value in item.items():
                    lines.extend(_render_value(str(sub_key), sub_value, indent + 4))
                continue
            rendered = json.dumps(item, ensure_ascii=False, indent=2)
            lines.append(f"{item_prefix}- |")
            lines.extend(_render_block_text(rendered, indent + 4))
        return lines

    return [f"{prefix}{key}: {value}"]


def _format_entry(ts: str, event: str, trace_id: str, payload: dict[str, Any]) -> str:
    lines = [
        "=" * 96,
        f"[{ts}] {event}",
        f"trace_id: {trace_id}",
        "-" * 96,
    ]
    for key, value in payload.items():
        lines.extend(_render_value(key, value, 0))
        lines.append("")
    if lines[-1] == "":
        lines.pop()
    lines.append("=" * 96)
    return "\n".join(lines)


def append_writer_log(
    settings: Settings,
    *,
    event: str,
    trace_id: str,
    payload: dict[str, Any],
) -> Path:
    log_dir = Path(settings.storage.log_dir)
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / "writer-ai-dialogue.log"

    ts = datetime.now().isoformat(timespec="seconds")
    normalized_payload = _normalize_payload(payload)
    entry_text = _format_entry(ts, event, trace_id, normalized_payload)

    with log_file.open("a", encoding="utf-8") as fp:
        fp.write(entry_text)
        fp.write("\n\n")

    return log_file
