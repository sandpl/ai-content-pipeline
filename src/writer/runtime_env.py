"""共享的 CLI 运行时环境构造。"""

from __future__ import annotations

import os
from collections.abc import Mapping
from pathlib import Path

_PACKAGED_CHILD_ENV_ALLOWLIST = {
    "HOME",
    "LANG",
    "LC_ALL",
    "LOGNAME",
    "TMPDIR",
    "USER",
    "SHELL",
    "TERM",
    "COLORTERM",
    "CODEX_HOME",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
}

_AGENT_ENV_ALLOWLIST = {
    "claude-code": {
        "ANTHROPIC_BASE_URL",
    },
    "codex": {
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
    },
    "gemini": {
        "GOOGLE_API_KEY",
        "GEMINI_API_KEY",
        "GEMINI_BASE_URL",
    },
}

_STATIC_PATH_CANDIDATES = (
    ".local/bin",
    ".opencode/bin",
    ".cargo/bin",
    ".bun/bin",
    ".volta/bin",
)

_SYSTEM_PATH_CANDIDATES = (
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
)


def _upper_env_map(base_env: Mapping[str, str | None]) -> dict[str, str]:
    return {
        key.upper(): value
        for key, value in base_env.items()
        if value is not None and value != ""
    }


def _agent_env_allowlist(
    agent_id: str,
    base_env: Mapping[str, str | None],
) -> set[str]:
    allowlist = set(_AGENT_ENV_ALLOWLIST.get(agent_id, set()))
    # Claude Code 默认优先使用本地登录态；只有显式配置自定义 base URL 时，
    # 才透传 API key 给兼容 Anthropic 协议的代理端点。
    if agent_id == "claude-code":
        upper_env = _upper_env_map(base_env)
        base_url = upper_env.get("ANTHROPIC_BASE_URL", "")
        if base_url.strip():
            allowlist.add("ANTHROPIC_API_KEY")
    return allowlist


def _should_forward_child_env(
    key: str,
    allowed_agent_env: set[str],
) -> bool:
    upper_key = key.upper()
    return (
        upper_key in _PACKAGED_CHILD_ENV_ALLOWLIST
        or upper_key in allowed_agent_env
    )


def _existing_dirs_under(root: Path, *segments: str) -> list[str]:
    dirs: list[str] = []
    try:
        for entry in root.iterdir():
            if not entry.is_dir():
                continue
            candidate = entry.joinpath(*segments)
            if candidate.exists():
                dirs.append(str(candidate))
    except OSError:
        return dirs
    return dirs


def _collect_node_bin_candidates(home: Path) -> list[str]:
    return [
        *_existing_dirs_under(home / ".nvm" / "versions" / "node", "bin"),
        *_existing_dirs_under(
            home / ".local" / "share" / "fnm" / "node-versions",
            "installation",
            "bin",
        ),
        *_existing_dirs_under(
            home / ".local" / "share" / "mise" / "installs" / "node",
            "bin",
        ),
    ]


def _resolve_child_path_env(base_path: str | None, home_dir: str) -> str:
    home = Path(home_dir).expanduser()
    candidates = [
        *(base_path or "").split(os.pathsep),
        *(str(home / rel) for rel in _STATIC_PATH_CANDIDATES),
        *_collect_node_bin_candidates(home),
        *_SYSTEM_PATH_CANDIDATES,
    ]
    deduped: list[str] = []
    seen: set[str] = set()
    for candidate in candidates:
        if not candidate or candidate in seen:
            continue
        deduped.append(candidate)
        seen.add(candidate)
    return os.pathsep.join(deduped)


def create_runtime_env(
    base_env: Mapping[str, str | None],
    *,
    agent_id: str,
    mode: str,
    project_dir: str,
    model: str | None = None,
    reasoning: str | None = None,
) -> dict[str, str]:
    """构建共享的子进程运行时环境。"""
    allowed_agent_env = _agent_env_allowlist(agent_id, base_env)
    env = {
        key: value
        for key, value in base_env.items()
        if value is not None and _should_forward_child_env(key, allowed_agent_env)
    }
    home_dir = env.get("HOME") or os.path.expanduser("~")
    env["PATH"] = _resolve_child_path_env(base_env.get("PATH"), home_dir)
    env.update(
        {
            "WRITER_RUNTIME": "stream-executor",
            "WRITER_PROJECT_DIR": project_dir,
            "WRITER_PROJECT_ROOT": project_dir,
            "WRITER_AGENT_ID": agent_id,
            "WRITER_MODE": mode,
        }
    )
    if model:
        env["WRITER_MODEL"] = model
    else:
        env.pop("WRITER_MODEL", None)
    if reasoning:
        env["WRITER_REASONING"] = reasoning
    else:
        env.pop("WRITER_REASONING", None)
    return env
