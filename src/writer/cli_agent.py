"""CLI Agent 执行器 — spawn 子进程调用 Claude Code / Codex / Gemini 等 CLI 工具

版本扫描逻辑对齐 open-design agents.ts：
- resolveOnPath：在 PATH 中解析二进制文件绝对路径
- probe：探测单个 agent（版本 + 能力标志）
- detect_cli_agents：并行探测所有 agent，结果缓存以供 rescan
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

from src.config.settings import WriterAgentConfig
from src.writer.runtime_env import create_runtime_env


@dataclass
class CLIAgentResult:
    """CLI Agent 执行结果"""

    text: str  # 最终文本输出
    exit_code: int = 0
    error: str = ""


CODEX_FALLBACK_MODELS = [
    {"id": "gpt-5.5", "label": "GPT-5.5"},
    {"id": "gpt-5.4", "label": "GPT-5.4"},
]
CODEX_REASONING_OPTIONS = [
    {"id": "low", "label": "Low"},
    {"id": "medium", "label": "Medium"},
    {"id": "high", "label": "High"},
    {"id": "xhigh", "label": "XHigh"},
]


def _clamp_codex_reasoning(model_id: str | None, effort: str | None) -> str | None:
    """对齐 Open Design：把用户选择的 reasoning 档位裁剪到模型可接受范围。"""
    if not effort:
        return effort
    raw = (model_id or "").strip()
    model = raw.split("/")[-1] if "/" in raw else raw
    if model.startswith("gpt-5.4") or model.startswith("gpt-5.5"):
        return "low" if effort == "minimal" else effort
    return effort


# --------------- Agent 定义（对齐 open-design AGENT_DEFS 格式） ---------------
#
# 每个 entry 包含：
#   bin           - 命令行可执行文件名
#   version_args  - 获取版本号的参数（参考 OD 的 versionArgs）
#   help_args     - 获取 --help 输出用于能力探测（参考 OD 的 helpArgs）
#   capability_flags - { flag字符串: 能力键名 }，在 help 输出中探测
#   build_args    - 构建运行参数的函数（接收 capabilities dict）
#   prompt_via_stdin - 是否通过 stdin 传入 prompt
#   stream_format - 输出格式（claude-text / codex-text / plain）

_CLI_AGENT_DEFS: dict[str, dict] = {
    "claude-code": {
        "bin": "claude",
        "version_args": ["--version"],
        "help_args": ["--help"],
        # 只探测可选 flag（对齐 OD：只有 partialMessages/addDir 才条件化）
        "capability_flags": {
            "--include-partial-messages": "has_partial_messages",
            "--add-dir": "has_add_dir",
        },
        # 核心 flag 始终添加，不依赖 caps（对齐 OD buildArgs）
        "build_args": lambda caps, _options=None, _runtime_context=None: (
            ["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "bypassPermissions"]
            + (["--include-partial-messages"] if caps.get("has_partial_messages") else [])
        ),
        "prompt_via_stdin": True,
        "stream_format": "claude-stream-json",
    },
    "codex": {
        "bin": "codex",
        "version_args": ["--version"],
        "help_args": ["exec", "--help"],
        "capability_flags": {},  # 不再条件化，始终使用固定参数
        "fallback_models": CODEX_FALLBACK_MODELS,
        "reasoning_options": CODEX_REASONING_OPTIONS,
        # 对齐 OD buildArgs：保留 workspace-write sandbox，并显式传入 cwd。
        "build_args": lambda _caps, options=None, runtime_context=None: (
            [
                "exec",
                "--json",
                "--skip-git-repo-check",
                "--sandbox",
                "workspace-write",
                "-c",
                "sandbox_workspace_write.network_access=true",
            ]
            + (
                ["-C", runtime_context["cwd"]]
                if runtime_context and runtime_context.get("cwd")
                else []
            )
            + (
                ["--model", options["model"]]
                if options and options.get("model")
                else []
            )
            + (
                ["-c", f'model_reasoning_effort="{_clamp_codex_reasoning(options.get("model"), options.get("reasoning"))}"']
                if options and options.get("reasoning")
                else []
            )
            + ["-"]  # stdin 哨兵
        ),
        "prompt_via_stdin": True,
        "stream_format": "codex-json",
    },
    "gemini": {
        "bin": "gemini",
        "version_args": ["--version"],
        "help_args": ["--help"],
        "capability_flags": {},  # 不再条件化
        # 对齐 OD buildArgs：必须包含 --output-format stream-json --skip-trust
        "build_args": lambda _caps, _options=None, _runtime_context=None: [
            "--output-format", "stream-json",
            "--skip-trust",
            "--yolo",
        ],
        "prompt_via_stdin": True,
        "stream_format": "gemini-json",
    },
}

# 缓存探测结果（类似 OD 的 agentCapabilities Map），key=agent_id
_agent_capabilities: dict[str, dict] = {}
# 缓存最近一次 detect 的结果（支持 rescan）
_detect_cache: list[dict] | None = None
_PROJECT_ROOT = Path(__file__).resolve().parents[2]


def _probe_one(agent_id: str, definition: dict) -> dict:
    """探测单个 CLI Agent（对齐 OD 的 probe 函数）

    流程：
    1. resolveOnPath — 在 PATH 中找到绝对路径
    2. 执行 version_args 获取版本号（失败不影响 available 标记）
    3. 执行 help_args 探测 capability_flags（失败则能力全为 False）
    """
    bin_name = definition["bin"]
    resolved = shutil.which(bin_name)
    if not resolved:
        return {
            "id": agent_id,
            "bin": bin_name,
            "available": False,
            "path": None,
            "version": None,
            "capabilities": {},
        }

    # 1. 获取版本号（类似 OD 的 execFileP(resolved, def.versionArgs, { timeout: 3000 })）
    version: str | None = None
    try:
        proc = subprocess.run(
            [resolved] + definition.get("version_args", ["--version"]),
            capture_output=True,
            text=True,
            timeout=3,
        )
        if proc.stdout.strip():
            version = proc.stdout.strip().split("\n")[0]
        elif proc.returncode != 0 and proc.stderr.strip():
            # 某些 CLI 版本输出在 stderr（如旧版 codex）
            version = proc.stderr.strip().split("\n")[0]
    except (subprocess.TimeoutExpired, OSError):
        pass  # binary exists but --version failed; still mark available

    # 2. 探测能力标志（类似 OD 的 helpArgs + capabilityFlags 逻辑）
    caps: dict[str, bool] = {}
    help_args = definition.get("help_args")
    cap_flags = definition.get("capability_flags", {})
    if help_args and cap_flags:
        try:
            proc = subprocess.run(
                [resolved] + help_args,
                capture_output=True,
                text=True,
                timeout=5,
            )
            # --help 通常输出在 stdout，但部分工具输出在 stderr
            help_text = proc.stdout + proc.stderr
            for flag, key in cap_flags.items():
                caps[key] = flag in help_text
        except (subprocess.TimeoutExpired, OSError):
            pass  # 失败则 caps 全为 False，buildArgs 退回安全基线

    # 缓存能力结果（buildArgs 会用到）
    _agent_capabilities[agent_id] = caps

    return {
        "id": agent_id,
        "bin": bin_name,
        "available": True,
        "path": resolved,
        "version": version,
        "capabilities": caps,
    }


def detect_cli_agents(force_rescan: bool = False) -> list[dict]:
    """并行探测所有 CLI Agent（对齐 OD 的 detectAgents + Promise.all 模式）

    Args:
        force_rescan: True 时忽略缓存，重新扫描（对应 OD 的 /api/agents rescan）
    """
    global _detect_cache
    if not force_rescan and _detect_cache is not None:
        return _detect_cache

    # 串行探测（Python 中 subprocess 本身是阻塞的，asyncio 版本见下方）
    results = [
        _probe_one(agent_id, definition)
        for agent_id, definition in _CLI_AGENT_DEFS.items()
    ]
    _detect_cache = results
    return results


async def detect_cli_agents_async(force_rescan: bool = False) -> list[dict]:
    """异步并行探测所有 CLI Agent（对齐 OD 的 Promise.all(AGENT_DEFS.map(probe))）"""
    global _detect_cache
    if not force_rescan and _detect_cache is not None:
        return _detect_cache

    loop = asyncio.get_event_loop()
    tasks = [
        loop.run_in_executor(None, _probe_one, agent_id, definition)
        for agent_id, definition in _CLI_AGENT_DEFS.items()
    ]
    results = list(await asyncio.gather(*tasks))
    _detect_cache = results
    return results


def is_cli_agent(agent: WriterAgentConfig) -> bool:
    """判断是否为 CLI 类型 Agent"""
    return agent.type == "cli"


def _get_cli_def(agent: WriterAgentConfig) -> dict | None:
    """获取 CLI Agent 定义"""
    return _CLI_AGENT_DEFS.get(agent.id)


def get_cli_agent_options(agent_id: str) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    """返回 CLI Agent 的模型/推理选项，供 API 和前端展示。"""
    definition = _CLI_AGENT_DEFS.get(agent_id, {})
    model_options = definition.get("fallback_models", [])
    reasoning_options = definition.get("reasoning_options", [])
    return list(model_options), list(reasoning_options)


def _build_cli_args(
    agent: WriterAgentConfig,
    *,
    model: str | None = None,
    reasoning: str | None = None,
    cwd: str | None = None,
) -> list[str]:
    """构建 CLI 命令参数（对齐 OD 的 buildArgs(caps, options, runtimeContext)）。"""
    definition = _get_cli_def(agent)
    if definition:
        caps = _agent_capabilities.get(agent.id, {})
        options = {"model": model, "reasoning": reasoning}
        runtime_context = {"cwd": cwd}
        return definition["build_args"](caps, options, runtime_context)
    return ["-p"]


def run_cli_agent(
    agent: WriterAgentConfig,
    prompt: str,
    *,
    model: str | None = None,
    reasoning: str | None = None,
    cwd: str | None = None,
) -> CLIAgentResult:
    """同步执行 CLI Agent（在 FastAPI 中可被线程池调用）"""
    bin_path = shutil.which(agent.bin)
    if not bin_path:
        return CLIAgentResult(
            text="",
            exit_code=-1,
            error=f"CLI 工具 '{agent.bin}' 未安装或不在 PATH 中",
        )

    effective_cwd = cwd or str(_PROJECT_ROOT)
    args = _build_cli_args(agent, model=model, reasoning=reasoning, cwd=effective_cwd)
    cmd = [bin_path] + args
    runtime_env = create_runtime_env(
        os.environ,
        agent_id=agent.id,
        mode="sync-cli",
        project_dir=effective_cwd,
        model=model,
        reasoning=reasoning,
    )

    definition = _get_cli_def(agent)
    prompt_via_stdin = definition.get("prompt_via_stdin", True) if definition else True

    try:
        proc = subprocess.run(
            cmd,
            input=prompt if prompt_via_stdin else None,
            capture_output=True,
            text=True,
            timeout=agent.timeout_seconds,
            cwd=effective_cwd,
            env=runtime_env,
        )
    except subprocess.TimeoutExpired:
        return CLIAgentResult(
            text="",
            exit_code=-1,
            error=f"CLI Agent 执行超时（{agent.timeout_seconds}s）",
        )
    except OSError as e:
        return CLIAgentResult(
            text="",
            exit_code=-1,
            error=f"无法启动 CLI Agent: {e}",
        )

    if proc.returncode != 0:
        return CLIAgentResult(
            text=proc.stdout,
            exit_code=proc.returncode,
            error=proc.stderr or f"CLI Agent 退出码 {proc.returncode}",
        )

    # 根据 stream_format 解析输出
    raw_output = proc.stdout
    text = _parse_output(agent, raw_output)
    return CLIAgentResult(text=text, exit_code=0)


async def run_cli_agent_async(
    agent: WriterAgentConfig,
    prompt: str,
    *,
    model: str | None = None,
    reasoning: str | None = None,
    cwd: str | None = None,
) -> CLIAgentResult:
    """异步执行 CLI Agent"""
    bin_path = shutil.which(agent.bin)
    if not bin_path:
        return CLIAgentResult(
            text="",
            exit_code=-1,
            error=f"CLI 工具 '{agent.bin}' 未安装或不在 PATH 中",
        )
    effective_cwd = cwd or str(_PROJECT_ROOT)
    args = _build_cli_args(agent, model=model, reasoning=reasoning, cwd=effective_cwd)
    cmd = [bin_path] + args
    runtime_env = create_runtime_env(
        os.environ,
        agent_id=agent.id,
        mode="async-cli",
        project_dir=effective_cwd,
        model=model,
        reasoning=reasoning,
    )

    definition = _get_cli_def(agent)
    prompt_via_stdin = definition.get("prompt_via_stdin", True) if definition else True

    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdin=asyncio.subprocess.PIPE if prompt_via_stdin else None,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=effective_cwd,
            env=runtime_env,
        )
        stdout_bytes, stderr_bytes = await asyncio.wait_for(
            proc.communicate(input=prompt.encode() if prompt_via_stdin else None),
            timeout=agent.timeout_seconds,
        )
    except TimeoutError:
        proc.kill()
        return CLIAgentResult(
            text="",
            exit_code=-1,
            error=f"CLI Agent 执行超时（{agent.timeout_seconds}s）",
        )
    except OSError as e:
        return CLIAgentResult(
            text="",
            exit_code=-1,
            error=f"无法启动 CLI Agent: {e}",
        )

    stdout = stdout_bytes.decode(errors="replace")
    stderr = stderr_bytes.decode(errors="replace")

    if proc.returncode != 0:
        return CLIAgentResult(
            text=stdout,
            exit_code=proc.returncode or -1,
            error=stderr or f"CLI Agent 退出码 {proc.returncode}",
        )

    text = _parse_output(agent, stdout)
    return CLIAgentResult(text=text, exit_code=0)


def _parse_output(agent: WriterAgentConfig, raw: str) -> str:
    """根据 stream_format 解析 CLI 输出，提取最终文本"""
    fmt = agent.stream_format

    if fmt == "claude-stream-json":
        return _parse_claude_stream_json(raw)
    elif fmt in {"json-event-stream", "codex-json"}:
        return _parse_codex_json_stream(raw)
    else:
        # plain / claude-text / codex-text: 直接返回原始文本
        return raw.strip()


def _parse_claude_stream_json(raw: str) -> str:
    """解析 Claude Code stream-json 格式，提取 assistant text"""
    parts = []
    for line in raw.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        # Claude Code stream-json 的 text delta 事件
        if event.get("type") == "assistant" and "message" in event:
            msg = event["message"]
            if isinstance(msg, str):
                parts.append(msg)
            elif isinstance(msg, dict) and "content" in msg:
                for block in msg["content"]:
                    if isinstance(block, dict) and block.get("type") == "text":
                        parts.append(block.get("text", ""))
        elif event.get("type") == "content_block_delta":
            delta = event.get("delta", {})
            if delta.get("type") == "text_delta":
                parts.append(delta.get("text", ""))
    return "".join(parts).strip() if parts else raw.strip()


def _parse_codex_json_stream(raw: str) -> str:
    """解析 Codex json-event-stream 格式，提取文本"""
    parts = []
    for line in raw.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        # Codex 输出 message 事件
        etype = event.get("type", "")
        if etype == "message" and "content" in event:
            parts.append(event["content"])
        elif etype == "text":
            parts.append(event.get("text", ""))
    return "".join(parts).strip() if parts else raw.strip()


def extract_json_from_text(text: str) -> str:
    """从 CLI Agent 输出文本中提取 JSON 块"""
    # 尝试直接解析
    stripped = text.strip()
    if stripped.startswith("{") or stripped.startswith("["):
        try:
            json.loads(stripped)
            return stripped
        except json.JSONDecodeError:
            pass

    # 从 markdown 代码块中提取
    pattern = r"```(?:json)?\s*\n([\s\S]*?)\n```"
    matches = re.findall(pattern, text)
    for match in reversed(matches):  # 优先取最后一个（通常是最终结果）
        match = match.strip()
        if match.startswith("{") or match.startswith("["):
            try:
                json.loads(match)
                return match
            except json.JSONDecodeError:
                continue

    # 从头扫描所有完整 JSON 对象，优先返回“最后一个合法且最外层”的对象。
    candidates: list[str] = []
    start: int | None = None
    depth = 0
    in_string = False
    escape = False
    for index, char in enumerate(text):
        if in_string:
            if escape:
                escape = False
            elif char == "\\":
                escape = True
            elif char == '"':
                in_string = False
            continue

        if char == '"':
            in_string = True
            continue

        if char == "{":
            if depth == 0:
                start = index
            depth += 1
            continue

        if char == "}" and depth > 0:
            depth -= 1
            if depth == 0 and start is not None:
                candidate = text[start : index + 1]
                try:
                    json.loads(candidate)
                    candidates.append(candidate)
                except json.JSONDecodeError:
                    pass
                start = None

    if candidates:
        return max(candidates, key=len)

    return text
