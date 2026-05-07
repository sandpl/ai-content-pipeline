"""统一的写作 Prompt 组装器。"""

from __future__ import annotations

import json

from src.writer.skill_loader import WriterSkill, compose_skill_prompt

BASE_TEMPLATE = """
{skill_prompt}

# 选题上下文

{topic_context}

# 生成要求

{generation_directive}

# 输出格式

{json_schema}
""".strip()

MODE_SKILL_MAP: dict[str, str] = {
    "tweets": "short",
    "thread": "thread",
    "article": "article",
    "short": "short",
}


def build_generation_directive(mode: str, count: int) -> str:
    if mode in ("tweets", "short"):
        return f"生成 {count} 条短推，每条不超过 280 字（中文）。"
    if mode == "thread":
        return (
            f"生成一个 {count} 条的 Thread。\n"
            "除了正文内容，还要为合适的条目补充视觉表达建议，如配图类型、出图提示词、图注和上下条之间的过渡。"
        )
    return (
        "生成一篇 2000-4000 字的公众号文章。\n"
        "正文不要只给纯文本，而要组织成适合排版展示的 blocks，必要时加入小标题、引用、清单、插图建议和提示性信息块。"
    )


def format_conversation(conversation: list[dict] | None) -> str:
    if not conversation:
        return ""

    parts: list[str] = []
    for item in conversation:
        role = str(item.get("role", "")).strip()
        content = str(item.get("content", "")).strip()
        if not role or not content:
            continue
        role_label = "用户" if role == "user" else "助手"
        parts.append(f"## {role_label}\n{content}")
    return "\n\n".join(parts)


def select_skill_for_mode(
    skills: list[WriterSkill],
    mode: str,
    skill_id: str | None,
) -> WriterSkill | None:
    skills_map = {skill.id: skill for skill in skills}
    expected_mode = MODE_SKILL_MAP.get(mode, mode)

    selected = skills_map.get(skill_id or "")
    if selected and (not selected.mode or selected.mode == expected_mode):
        return selected

    for skill in skills:
        if skill.mode == expected_mode:
            return skill
    return None


def compose_writer_prompt(
    *,
    mode: str,
    topic_context_text: str,
    count: int,
    schema_text: str,
    skill: WriterSkill | None,
    craft_dir: str,
    conversation: list[dict] | None = None,
    user_message: str | None = None,
    latest_result: dict | None = None,
    latest_text: str | None = None,
    response_mode: str = "structured",
) -> str:
    skill_prompt = compose_skill_prompt(skill, craft_dir) if skill else ""

    if user_message and response_mode == "chat":
        convo_text = format_conversation(conversation)
        result_text = (
            json.dumps(latest_result, ensure_ascii=False, indent=2)
            if latest_result
            else ""
        )
        latest_text = (latest_text or "").strip()
        parts = [skill_prompt] if skill_prompt else []
        parts.append("# 当前写作任务")
        parts.append(build_generation_directive(mode, count))
        parts.append("# 选题上下文")
        parts.append(topic_context_text)
        if result_text:
            parts.append("# 当前最新结构化结果")
            parts.append(result_text)
        elif latest_text:
            parts.append("# 当前最新文本输出")
            parts.append(latest_text)
        if convo_text:
            parts.append("# 已有对话历史")
            parts.append(convo_text)
        parts.append("# 用户本轮新要求")
        parts.append(user_message.strip())
        parts.append(
            "# 回复要求\n"
            "直接回应用户当前要求，保持连续对话口吻。\n"
            "如果用户要求修改文案，请直接给出修改后的内容。\n"
            "如果没有明确要求 JSON，就不要输出 JSON Schema 或解释系统提示。"
        )
        return "\n\n".join(part for part in parts if part)

    if user_message and response_mode == "structured":
        convo_text = format_conversation(conversation)
        result_text = (
            json.dumps(latest_result, ensure_ascii=False, indent=2)
            if latest_result
            else ""
        )
        latest_text = (latest_text or "").strip()
        parts = [skill_prompt] if skill_prompt else []
        parts.append("# 当前写作任务")
        parts.append(build_generation_directive(mode, count))
        parts.append("# 选题上下文")
        parts.append(topic_context_text)
        if result_text:
            parts.append("# 当前左侧最新结构化结果")
            parts.append(result_text)
        elif latest_text:
            parts.append("# 当前左侧最新文本结果")
            parts.append(latest_text)
        if convo_text:
            parts.append("# 历史协作记录")
            parts.append(convo_text)
        parts.append("# 用户本轮改写要求")
        parts.append(user_message.strip())
        parts.append(
            "# 回写要求\n"
            "你正在修改左侧正式产物，而不是普通聊天回复。\n"
            "必须返回完整的结构化结果，而不是只返回局部修改建议。\n"
            "如果用户只要求修改其中一部分，也要输出修改后的完整结果。\n"
            "不要输出解释、不要输出 markdown 包裹、不要输出多余说明，只返回符合 schema 的 JSON。"
        )
        parts.append("# 输出格式")
        parts.append(schema_text)
        return "\n\n".join(part for part in parts if part)

    return BASE_TEMPLATE.format(
        skill_prompt=skill_prompt,
        topic_context=topic_context_text,
        generation_directive=build_generation_directive(mode, count),
        json_schema=schema_text,
    )
