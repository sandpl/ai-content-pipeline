"""SSE 流式 CLI Agent 执行器

架构对齐 open-design daemon/src/server.ts + json-event-stream.ts：
- stdout/stderr 全程 on('data') 事件驱动（asyncio.create_task 并发读）
- 按 stream_format 路由到专用解析器（claude / codex / gemini / plain）
- asyncio.wait() 驱动主循环，每 20s 发 keepalive，整体 deadline 超时
- stdin 写完立即 close（对齐 OD 的 child.stdin.end(composed)）
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
from collections.abc import AsyncGenerator
from pathlib import Path

from pydantic import BaseModel

from src.config.settings import Settings
from src.writer.agent_manager import get_agent_config
from src.writer.cli_agent import (
    _CLI_AGENT_DEFS,
    _build_cli_args,
    extract_json_from_text,
)
from src.writer.interaction_log import append_writer_log
from src.writer.models import (
    ArticleGenerationOut,
    ThreadGenerationOut,
    TopicContext,
    TweetsGenerationOut,
)
from src.writer.prompt_composer import compose_writer_prompt, select_skill_for_mode
from src.writer.runtime_env import create_runtime_env
from src.writer.skill_loader import load_skills

# --------------- 路径常量 ---------------

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
_SKILLS_DIR = _PROJECT_ROOT / "writer-skills"
_CRAFT_DIR = _SKILLS_DIR / "craft"
# --------------- mode 映射 ---------------

_MODE_MODEL_MAP: dict[str, type[BaseModel]] = {
    "tweets": TweetsGenerationOut,
    "thread": ThreadGenerationOut,
    "article": ArticleGenerationOut,
}

# --------------- SSE 工具函数 ---------------

def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _keepalive() -> str:
    """SSE 注释行，保持连接（对齐 OD 的 writeKeepAlive）"""
    return ": keepalive\n\n"

def _build_full_prompt(
    mode: str,
    topic_context: TopicContext,
    count: int,
    skill_id: str | None,
    conversation: list[dict] | None = None,
    user_message: str | None = None,
    latest_result: dict | None = None,
    latest_text: str | None = None,
    response_mode: str = "structured",
) -> str:
    skills = load_skills(_SKILLS_DIR)
    model_cls = _MODE_MODEL_MAP.get(mode, TweetsGenerationOut)
    schema_str = json.dumps(model_cls.model_json_schema(), ensure_ascii=False, indent=2)
    skill = select_skill_for_mode(skills, mode, skill_id)
    return compose_writer_prompt(
        mode=mode,
        topic_context_text=topic_context.to_prompt_text(),
        count=count,
        schema_text=schema_str,
        skill=skill,
        craft_dir=str(_CRAFT_DIR),
        conversation=conversation,
        user_message=user_message,
        latest_result=latest_result,
        latest_text=latest_text,
        response_mode=response_mode,
    )


# --------------- 结果解析 ---------------

def _try_parse_result(raw_text: str, mode: str) -> tuple[str, dict]:
    model_cls = _MODE_MODEL_MAP.get(mode)
    if not model_cls:
        return mode, {"raw": raw_text}
    json_str = extract_json_from_text(raw_text)
    try:
        data = json.loads(json_str)
        parsed = model_cls.model_validate(data)
        return mode, parsed.model_dump()
    except Exception:
        return mode, {"raw": raw_text}


def _build_parse_debug_payload(raw_text: str, mode: str) -> dict:
    json_str = extract_json_from_text(raw_text)
    payload = {
        "mode": mode,
        "raw_prefix": raw_text[:400],
        "json_prefix": json_str[:400],
        "raw_length": len(raw_text),
        "json_length": len(json_str),
        "starts_with_json": raw_text.lstrip().startswith(("{", "[")),
    }
    try:
        data = json.loads(json_str)
        payload["json_loaded"] = True
        if isinstance(data, dict):
            payload["json_keys"] = list(data.keys())[:12]
            blocks = data.get("blocks")
            if isinstance(blocks, list):
                payload["blocks_count"] = len(blocks)
                payload["blocks_types"] = [
                    item.get("type", "") for item in blocks[:12] if isinstance(item, dict)
                ]
        return payload
    except Exception as exc:  # noqa: BLE001
        payload["json_loaded"] = False
        payload["parse_error"] = repr(exc)
        return payload


# --------------- 输出解析器（对齐 OD 的 stream handlers）---------------

class _ParsedEvent:
    """解析器向队列推送的内部事件"""
    __slots__ = ("type", "payload")

    def __init__(self, type_: str, **payload: object) -> None:
        self.type = type_
        self.payload = payload


def _truncate_stream_output(text: str, limit: int = 2400) -> tuple[str, bool]:
    if len(text) <= limit:
        return text, False
    return f"{text[:limit]}\n\n...[truncated]", True


def _parse_claude_stream_json(line: str, out: list[_ParsedEvent]) -> None:
    """解析 Claude Code --output-format stream-json 的 JSONL 行

    对齐 OD claude-stream.ts createClaudeStreamHandler
    """
    try:
        obj = json.loads(line)
    except json.JSONDecodeError:
        out.append(_ParsedEvent("raw", line=line))
        return

    t = obj.get("type", "")

    if t == "system" and obj.get("subtype") == "init":
        out.append(_ParsedEvent("status", label="initializing",
                                model=obj.get("model"), session_id=obj.get("session_id")))
        return

    if t == "stream_event":
        ev = obj.get("event", {})
        ev_type = ev.get("type", "")
        if ev_type == "message_start":
            out.append(_ParsedEvent("status", label="streaming"))
        elif ev_type == "content_block_delta":
            delta = ev.get("delta", {})
            if delta.get("type") == "text_delta":
                text = delta.get("text", "")
                if text:
                    out.append(_ParsedEvent("text_delta", delta=text))
        return

    if t == "assistant":
        # Fallback: emit text blocks not already streamed
        for block in obj.get("message", {}).get("content", []):
            if block.get("type") == "text" and block.get("text"):
                out.append(_ParsedEvent("text_delta", delta=block["text"]))
        return

    if t == "result":
        usage = obj.get("usage", {})
        out.append(_ParsedEvent("usage",
                                input_tokens=usage.get("input_tokens"),
                                output_tokens=usage.get("output_tokens"),
                                cost_usd=obj.get("total_cost_usd"),
                                duration_ms=obj.get("duration_ms")))
        return


def _parse_codex_json(line: str, out: list[_ParsedEvent]) -> None:
    """解析 Codex --json JSONL 行

    对齐 OD json-event-stream.ts handleCodexEvent
    """
    try:
        obj = json.loads(line)
    except json.JSONDecodeError:
        out.append(_ParsedEvent("raw", line=line))
        return

    t = obj.get("type", "")

    if t == "thread.started":
        out.append(_ParsedEvent("status", label="initializing"))
        return

    if t == "turn.started":
        out.append(_ParsedEvent("status", label="running"))
        return

    if t in ("item.started", "item.completed"):
        item = obj.get("item", {})
        if item.get("type") == "command_execution":
            if t == "item.started":
                out.append(_ParsedEvent("tool_use",
                                        id=item.get("id", ""),
                                        name="Bash",
                                        command=item.get("command", "")))
            else:
                output, truncated = _truncate_stream_output(str(item.get("aggregated_output", "")))
                out.append(_ParsedEvent("tool_result",
                                        id=item.get("id", ""),
                                        output=output,
                                        truncated=truncated,
                                        is_error=item.get("exit_code", 0) != 0))
        elif t == "item.completed" and item.get("type") == "agent_message":
            text = item.get("text", "")
            if text:
                out.append(_ParsedEvent("text_delta", delta=text))
        return

    if t == "turn.completed":
        usage = obj.get("usage", {})
        out.append(_ParsedEvent("usage",
                                input_tokens=usage.get("input_tokens"),
                                output_tokens=usage.get("output_tokens")))
        return


def _parse_gemini_json(line: str, out: list[_ParsedEvent]) -> None:
    """解析 Gemini CLI JSON 行

    对齐 OD json-event-stream.ts handleGeminiEvent
    """
    try:
        obj = json.loads(line)
    except json.JSONDecodeError:
        out.append(_ParsedEvent("raw", line=line))
        return

    t = obj.get("type", "")

    if t == "init":
        out.append(_ParsedEvent("status", label="initializing", model=obj.get("model")))
        return

    if t == "message" and obj.get("role") == "assistant":
        content = obj.get("content", "")
        if content:
            out.append(_ParsedEvent("text_delta", delta=content))
        return

    if t == "result":
        stats = obj.get("stats", {})
        out.append(_ParsedEvent("usage",
                                input_tokens=stats.get("input_tokens"),
                                output_tokens=stats.get("output_tokens"),
                                duration_ms=stats.get("duration_ms")))
        return


def _parse_plain(line: str, out: list[_ParsedEvent]) -> None:
    """plain 格式：每行直接作为 text_delta"""
    if line.strip():
        out.append(_ParsedEvent("text_delta", delta=line))


# stream_format → 解析函数
_PARSERS = {
    "claude-stream-json": _parse_claude_stream_json,
    "codex-json":         _parse_codex_json,
    "gemini-json":        _parse_gemini_json,
    "plain":              _parse_plain,
}


# --------------- 核心流式执行器 ---------------

async def stream_cli_agent(
    settings: Settings,
    mode: str,
    topics: list[TopicContext],
    count: int = 5,
    agent_id: str | None = None,
    model: str | None = None,
    reasoning: str | None = None,
    skill_id: str | None = None,
    conversation: list[dict] | None = None,
    user_message: str | None = None,
    latest_result: dict | None = None,
    latest_text: str | None = None,
    response_mode: str = "structured",
    trace_id: str = "",
) -> AsyncGenerator[str, None]:
    """异步流式执行 CLI Agent，yield 标准 SSE 事件字符串

    架构对齐 open-design：
    1. spawn 进程（cwd = project root）
    2. 立即启动 stdout/stderr 并发读取 tasks（防止 pipe deadlock）
    3. 写 stdin 后立即 close
    4. asyncio.wait() 驱动主循环，每 20s 发 keepalive
    5. 进程退出后解析结果，emit result + end
    """
    agent_config = get_agent_config(settings, agent_id)
    topic_ctx = topics[0] if topics else TopicContext(title="")
    prompt = _build_full_prompt(
        mode,
        topic_ctx,
        count,
        skill_id,
        conversation=conversation,
        user_message=user_message,
        latest_result=latest_result,
        latest_text=latest_text,
        response_mode=response_mode,
    )
    trace_id = trace_id or "writer-stream"
    append_writer_log(
        settings,
        event="writer.stream.prompt",
        trace_id=trace_id,
        payload={
            "mode": mode,
            "count": count,
            "agent_id": agent_config.id,
            "model": model,
            "reasoning": reasoning,
            "skill_id": skill_id,
            "response_mode": response_mode,
            "prompt": prompt,
        },
    )

    bin_path = shutil.which(agent_config.bin)
    if not bin_path:
        append_writer_log(
            settings,
            event="writer.stream.error",
            trace_id=trace_id,
            payload={
                "mode": mode,
                "agent_id": agent_config.id,
                "error": f"CLI 工具 '{agent_config.bin}' 未安装或不在 PATH",
            },
        )
        yield _sse("error", {"message": f"CLI 工具 '{agent_config.bin}' 未安装或不在 PATH"})
        yield _sse("end", {"status": "failed", "exit_code": -1})
        return

    definition = _CLI_AGENT_DEFS.get(agent_config.id, {})
    stream_format: str = definition.get("stream_format", "plain")
    prompt_via_stdin: bool = definition.get("prompt_via_stdin", True)
    parser = _PARSERS.get(stream_format, _parse_plain)

    args = _build_cli_args(
        agent_config,
        model=model,
        reasoning=reasoning,
        cwd=str(_PROJECT_ROOT),
    )
    cmd = [bin_path, *args]
    runtime_env = create_runtime_env(
        os.environ,
        agent_id=agent_config.id,
        mode=mode,
        project_dir=str(_PROJECT_ROOT),
        model=model,
        reasoning=reasoning,
    )

    yield _sse("start", {
        "agent_id": agent_config.id,
        "bin": agent_config.bin,
        "mode": mode,
        "stream_format": stream_format,
    })
    if stream_format == "plain":
        yield _sse("status", {"label": "initializing"})

    append_writer_log(
        settings,
        event="writer.stream.runtime",
        trace_id=trace_id,
        payload={
            "agent_id": agent_config.id,
            "mode": mode,
            "cwd": str(_PROJECT_ROOT),
            "cmd": cmd,
            "env_strategy": "packaged-sidecar-like",
            "runtime_env_keys": [
                key
                for key in (
                    "HOME",
                    "PATH",
                    "USER",
                    "SHELL",
                    "CODEX_HOME",
                    "WRITER_RUNTIME",
                    "WRITER_PROJECT_DIR",
                    "WRITER_AGENT_ID",
                    "WRITER_MODE",
                    "WRITER_MODEL",
                    "WRITER_REASONING",
                )
                if key in runtime_env
            ],
            "writer_runtime_env": {
                key: runtime_env[key]
                for key in runtime_env
                if key.startswith("WRITER_")
            },
            "runtime_env_values": {
                key: runtime_env[key]
                for key in ("HOME", "CODEX_HOME")
                if key in runtime_env
            },
            "runtime_path_prefix": runtime_env.get("PATH", "").split(os.pathsep)[:10],
        },
    )

    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdin=asyncio.subprocess.PIPE if prompt_via_stdin else None,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=str(_PROJECT_ROOT),
            env=runtime_env,
        )
    except OSError as e:
        append_writer_log(
            settings,
            event="writer.stream.error",
            trace_id=trace_id,
            payload={
                "mode": mode,
                "agent_id": agent_config.id,
                "error": f"无法启动 CLI: {e}",
            },
        )
        yield _sse("error", {"message": f"无法启动 CLI: {e}"})
        yield _sse("end", {"status": "failed", "exit_code": -1})
        return

    if stream_format == "plain":
        yield _sse("status", {"label": "running"})

    # ---- 事件队列（对齐 OD 的 send() 回调机制）----
    # 解析器把 _ParsedEvent 放入队列，主循环从队列取并 yield SSE
    ev_queue: asyncio.Queue[_ParsedEvent | None] = asyncio.Queue()

    # 累积 stdout 原始文本（用于调试）
    stdout_raw: list[str] = []
    stderr_raw: list[str] = []
    # 累积 text_delta 内容（用于最终 JSON 提取）
    text_delta_buffer: list[str] = []

    # ---- 并发读取任务（对齐 OD 的 child.stdout.on('data') + child.stderr.on('data')）----

    async def _read_stdout() -> None:
        """逐块读取 stdout，按 stream_format 解析后推入队列"""
        buf = ""
        assert proc.stdout is not None  # noqa: S101
        try:
            while True:
                chunk = await proc.stdout.read(4096)
                if not chunk:
                    break
                text = chunk.decode(errors="replace")
                stdout_raw.append(text)
                buf += text
                # 按行处理
                while "\n" in buf:
                    line, buf = buf.split("\n", 1)
                    line = line.rstrip("\r")
                    if not line:
                        continue
                    parsed: list[_ParsedEvent] = []
                    parser(line, parsed)
                    for ev in parsed:
                        await ev_queue.put(ev)
            # flush 剩余
            if buf.strip():
                stdout_raw.append(buf)
                parsed = []
                parser(buf.strip(), parsed)
                for ev in parsed:
                    await ev_queue.put(ev)
        except Exception:  # noqa: BLE001
            pass
        finally:
            await ev_queue.put(None)  # sentinel

    async def _drain_stderr() -> None:
        """持续读取 stderr，防止 pipe deadlock（对齐 OD 的 child.stderr.on('data')）"""
        assert proc.stderr is not None  # noqa: S101
        try:
            while True:
                chunk = await proc.stderr.read(4096)
                if not chunk:
                    break
                stderr_raw.append(chunk.decode(errors="replace"))
        except Exception:  # noqa: BLE001
            pass

    # ★ 先启动读取任务，再写 stdin — 防止 stderr 满导致死锁
    stdout_task = asyncio.create_task(_read_stdout())
    stderr_task = asyncio.create_task(_drain_stderr())

    # ---- 写 stdin（对齐 OD 的 child.stdin.end(composed, 'utf8')）----
    if prompt_via_stdin and proc.stdin:
        try:
            proc.stdin.write(prompt.encode())
            await proc.stdin.drain()
        except (BrokenPipeError, ConnectionResetError):
            pass
        proc.stdin.close()

    # ---- 主循环：从队列取事件并 yield SSE，每 20s 发 keepalive ----
    deadline = asyncio.get_event_loop().time() + agent_config.timeout_seconds
    _KEEPALIVE_INTERVAL = 20.0

    try:
        while True:
            now = asyncio.get_event_loop().time()
            remaining = deadline - now
            if remaining <= 0:
                proc.kill()
                await asyncio.gather(stdout_task, stderr_task, return_exceptions=True)
                append_writer_log(
                    settings,
                    event="writer.stream.error",
                    trace_id=trace_id,
                    payload={
                        "mode": mode,
                        "agent_id": agent_config.id,
                        "error": f"执行超时（{agent_config.timeout_seconds}s）",
                    },
                )
                yield _sse("error", {"message": f"执行超时（{agent_config.timeout_seconds}s）"})
                yield _sse("end", {"status": "failed", "exit_code": -1})
                return

            wait_timeout = min(_KEEPALIVE_INTERVAL, remaining)
            try:
                ev = await asyncio.wait_for(ev_queue.get(), timeout=wait_timeout)
            except TimeoutError:
                # 每 20s keepalive（对齐 OD 的 heartbeat setInterval）
                yield _keepalive()
                continue

            if ev is None:
                # stdout 读完，退出主循环
                break

            # 把内部事件转为 SSE 事件推送给前端
            if ev.type == "status":
                yield _sse("status", {"label": ev.payload.get("label", ""),
                                      **{k: v for k, v in ev.payload.items() if k != "label" and v is not None}})
            elif ev.type == "text_delta":
                delta = ev.payload.get("delta", "")
                text_delta_buffer.append(delta)
                yield _sse("text_delta", {"delta": delta})
            elif ev.type == "tool_use":
                yield _sse("tool_use", {k: v for k, v in ev.payload.items() if v is not None})
            elif ev.type == "tool_result":
                yield _sse("tool_result", {k: v for k, v in ev.payload.items() if v is not None})
            elif ev.type == "usage":
                yield _sse("usage", {k: v for k, v in ev.payload.items() if v is not None})
            elif ev.type == "raw":
                # raw 行直接作为 text_delta（内容可能是工具输出或模型回复）
                line = ev.payload.get("line", "")
                if line.strip():
                    yield _sse("text_delta", {"delta": line})

    except GeneratorExit:
        # 前端断开连接（abort）
        proc.kill()
        await asyncio.gather(stdout_task, stderr_task, return_exceptions=True)
        return

    # ---- 等待进程退出 + stderr 排清 ----
    await asyncio.gather(stderr_task, return_exceptions=True)
    await proc.wait()
    exit_code = proc.returncode or 0
    stderr_text = "".join(stderr_raw).strip()

    if exit_code != 0:
        append_writer_log(
            settings,
            event="writer.stream.error",
            trace_id=trace_id,
            payload={
                "mode": mode,
                "agent_id": agent_config.id,
                "exit_code": exit_code,
                "stderr": stderr_text,
                "stdout_tail": "".join(stdout_raw)[-4000:],
            },
        )
        yield _sse("error", {"message": stderr_text or f"CLI 退出码 {exit_code}"})
        yield _sse("end", {"status": "failed", "exit_code": exit_code})
        return

    # ---- 解析最终结果（优先从 text_delta 累积内容提取 JSON，回退到 stdout 原文）----
    yield _sse("status", {"label": "parsing"})
    full_text = "".join(text_delta_buffer).strip()
    if not full_text:
        full_text = "".join(stdout_raw)
    append_writer_log(
        settings,
        event="writer.stream.parse_debug",
        trace_id=trace_id,
        payload=_build_parse_debug_payload(full_text, mode),
    )
    if user_message and response_mode == "chat":
        result_type, result_data = "chat", {"content": full_text}
    else:
        result_type, result_data = _try_parse_result(full_text, mode)
    append_writer_log(
        settings,
        event="writer.stream.result",
        trace_id=trace_id,
        payload={
            "mode": mode,
            "agent_id": agent_config.id,
            "response_mode": response_mode,
            "result_type": result_type,
            "result_data": result_data,
            "assistant_text": full_text,
        },
    )
    yield _sse("result", {"type": result_type, "data": result_data})
    yield _sse("end", {"status": "succeeded", "exit_code": 0})
