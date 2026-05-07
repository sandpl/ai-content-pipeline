"""LangChain LLM 客户端工厂"""

from __future__ import annotations

from langchain_core.language_models import BaseChatModel
from langchain_deepseek import ChatDeepSeek


def build_llm_client(
    provider: str,
    model: str,
    api_key: str,
    base_url: str | None = None,
    temperature: float = 0.3,
    request_timeout_seconds: int | None = None,
) -> BaseChatModel:
    if provider == "deepseek":
        return ChatDeepSeek(
            model=model,
            api_key=api_key,
            base_url=base_url,
            temperature=temperature,
            timeout=request_timeout_seconds,
        )
    if provider == "qwen":
        from langchain_qwen import ChatQwen
        return ChatQwen(
            model=model,
            api_key=api_key,
            base_url=base_url or "https://dashscope.aliyuncs.com/compatible-mode/v1",
            temperature=temperature,
            timeout=request_timeout_seconds,
        )
    if provider == "openai":
        from langchain_openai import ChatOpenAI
        return ChatOpenAI(
            model=model,
            api_key=api_key,
            base_url=base_url,
            temperature=temperature,
            timeout=request_timeout_seconds,
        )
    raise ValueError(f"Unsupported LLM provider: {provider}")
