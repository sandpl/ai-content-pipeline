"""LLM 模块：LangChain 封装"""

from src.llm.client import build_llm_client
from src.llm.translator import translate_text

__all__ = ["build_llm_client", "translate_text"]
