"""Writer Agent 管理器 — 根据 agent_id 构建对应的 LLM 客户端或 CLI 执行器"""

from __future__ import annotations

import os
from dataclasses import dataclass

from langchain_core.language_models import BaseChatModel

from src.config.settings import Settings, WriterAgentConfig
from src.llm.client import build_llm_client
from src.writer.cli_agent import (
    detect_cli_agents,
    detect_cli_agents_async,
    get_cli_agent_options,
    is_cli_agent,
)


@dataclass
class AgentAvailability:
    """Agent 可用性信息（返回给前端）"""

    id: str
    type: str  # "api" | "cli"
    label: str
    description: str
    provider: str
    model: str
    available: bool = True
    version: str | None = None
    capabilities: dict | None = None  # 探测到的能力标志（对齐 OD 的 capabilities）
    model_options: list[dict[str, str]] | None = None
    reasoning_options: list[dict[str, str]] | None = None


def get_available_agents(settings: Settings) -> list[AgentAvailability]:
    """返回所有 Writer Agent 的可用性信息（含 CLI 并行探测，带缓存）"""
    cli_status = {item["id"]: item for item in detect_cli_agents()}
    return _build_agent_list(settings, cli_status)


async def get_available_agents_async(
    settings: Settings,
    force_rescan: bool = False,
) -> list[AgentAvailability]:
    """异步版本：并行探测 CLI Agent（对齐 OD 的 detectAgents + Promise.all）

    Args:
        force_rescan: 对应 OD 前端的「Rescan」按钮 — 忽略缓存重新扫描
    """
    cli_results = await detect_cli_agents_async(force_rescan=force_rescan)
    cli_status = {item["id"]: item for item in cli_results}
    return _build_agent_list(settings, cli_status)


def _build_agent_list(settings: Settings, cli_status: dict) -> list[AgentAvailability]:
    """根据 cli_status 构建 AgentAvailability 列表"""
    results = []
    for agent in settings.writer.agents:
        if agent.type == "cli":
            status = cli_status.get(agent.id, {})
            model_options, reasoning_options = get_cli_agent_options(agent.id)
            results.append(
                AgentAvailability(
                    id=agent.id,
                    type="cli",
                    label=agent.label or agent.id,
                    description=agent.description,
                    provider=f"cli:{agent.bin}",
                    model=agent.bin,
                    available=status.get("available", False),
                    version=status.get("version"),
                    capabilities=status.get("capabilities"),
                    model_options=model_options,
                    reasoning_options=reasoning_options,
                )
            )
        else:
            results.append(
                AgentAvailability(
                    id=agent.id,
                    type="api",
                    label=agent.label or agent.id,
                    description=agent.description,
                    provider=agent.provider,
                    model=agent.model,
                    available=True,
                )
            )
    return results


def get_agent_config(settings: Settings, agent_id: str | None = None) -> WriterAgentConfig:
    """获取指定 agent 的配置，不存在则用 default"""
    agents = settings.writer.agents
    if not agents:
        # 兜底：用全局 llm 配置构造
        return WriterAgentConfig(
            id="default",
            type="api",
            provider=settings.llm.provider,
            model=settings.llm.model,
            label="Default (全局 LLM)",
            base_url=settings.llm.base_url,
            api_key=settings.llm.api_key,
        )

    target_id = agent_id or settings.writer.default_agent
    for agent in agents:
        if agent.id == target_id:
            return agent

    # fallback to first
    return agents[0]


def _resolve_api_key(agent: WriterAgentConfig) -> str:
    """解析 API Key：优先 agent 配置 → 环境变量"""
    if agent.api_key:
        return agent.api_key

    # 按 provider 从环境变量获取
    env_map = {
        "deepseek": "DEEPSEEK_API_KEY",
        "openai": "OPENAI_API_KEY",
        "qwen": "QWEN_API_KEY",
    }
    env_key = env_map.get(agent.provider, f"{agent.provider.upper()}_API_KEY")
    return os.environ.get(env_key, "")


def build_writer_llm(settings: Settings, agent_id: str | None = None) -> BaseChatModel | None:
    """根据 agent_id 构建 Writer 专用的 LLM 客户端。CLI Agent 返回 None。"""
    agent = get_agent_config(settings, agent_id)

    if is_cli_agent(agent):
        return None

    api_key = _resolve_api_key(agent)
    return build_llm_client(
        provider=agent.provider,
        model=agent.model,
        api_key=api_key,
        base_url=agent.base_url,
        temperature=agent.temperature,
        request_timeout_seconds=agent.timeout_seconds,
    )
