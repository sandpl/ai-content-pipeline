"""翻译服务：基于 LangChain LCEL"""

from __future__ import annotations

from langchain_core.language_models import BaseChatModel
from langchain_core.output_parsers import StrOutputParser
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.runnables import RunnableSerializable


def build_translate_chain(
    llm: BaseChatModel,
    prompt_template: str,
) -> RunnableSerializable:
    prompt = ChatPromptTemplate.from_template(prompt_template)
    return prompt | llm | StrOutputParser()


def translate_text(
    text: str,
    target_lang: str,
    llm: BaseChatModel,
    prompt_template: str,
) -> str:
    chain = build_translate_chain(llm, prompt_template)
    return chain.invoke({"text": text, "target_lang": target_lang})
