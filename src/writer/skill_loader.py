"""Writer Skill 加载器 — 从 writer-skills/ 目录读取 SKILL.md

格式对齐 open-design skills-protocol：
- 支持顶层字段：name, description, triggers
- 支持 od: 扩展块：mode, platform, scenario, craft.requires 等
- 向后兼容扁平化格式（craft.requires 直接在顶层）
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

import yaml


@dataclass
class WriterSkill:
    """解析后的 Skill 定义"""

    id: str
    name: str
    description: str = ""
    triggers: list[str] = field(default_factory=list)
    # --- od: 扩展字段 ---
    mode: str = ""  # short / thread / article
    platform: str = ""  # twitter / wechat
    scenario: str = "general"  # general / marketing / ...
    craft_requires: list[str] = field(default_factory=list)
    tone: str = ""
    structure: str = ""
    evidence_policy: str = ""
    title_strategy: str = ""
    cta_style: str = ""
    anti_patterns: list[str] = field(default_factory=list)
    # ---
    body: str = ""  # SKILL.md 正文（去掉 front-matter 后的内容）
    dir: str = ""  # skill 目录绝对路径


_FRONTMATTER_RE = re.compile(r"^---\s*\n(.*?)\n---\s*\n?(.*)", re.DOTALL)


def _parse_frontmatter(raw: str) -> tuple[dict, str]:
    """解析 YAML front-matter，返回 (metadata, body)"""
    m = _FRONTMATTER_RE.match(raw)
    if not m:
        return {}, raw
    yaml_str, body = m.group(1), m.group(2)
    try:
        data = yaml.safe_load(yaml_str) or {}
    except yaml.YAMLError:
        data = {}
    return data, body


def _get_od_field(meta: dict, field_name: str, default=None):
    """获取 od: 扩展块中的字段，回退到顶层"""
    od = meta.get("od", {})
    if isinstance(od, dict) and field_name in od:
        return od[field_name]
    return meta.get(field_name, default)


def _normalize_list(value) -> list[str]:
    """标准化为字符串列表"""
    if value is None:
        return []
    if isinstance(value, str):
        return [value]
    if isinstance(value, list):
        return [str(v) for v in value if v]
    return []


def _normalize_craft_requires(meta: dict) -> list[str]:
    """解析 craft.requires，支持 od.craft.requires 和顶层 craft.requires"""
    # 优先从 od.craft.requires 获取
    od = meta.get("od", {})
    if isinstance(od, dict):
        craft = od.get("craft", {})
        if isinstance(craft, dict) and "requires" in craft:
            return _normalize_list(craft["requires"])

    # 回退到顶层 craft.requires
    craft = meta.get("craft", {})
    if isinstance(craft, dict) and "requires" in craft:
        return _normalize_list(craft["requires"])

    return []


def _get_prompt_meta(meta: dict) -> dict:
    od = meta.get("od", {})
    prompt = od.get("prompt", {}) if isinstance(od, dict) else {}
    return prompt if isinstance(prompt, dict) else {}


def _get_prompt_field(meta: dict, field_name: str, default=""):
    prompt = _get_prompt_meta(meta)
    if field_name in prompt:
        return prompt[field_name]
    return meta.get(field_name, default)


def _build_strategy_block(skill: WriterSkill) -> str:
    lines: list[str] = []
    if skill.tone:
        lines.append(f"- 语气风格：{skill.tone}")
    if skill.structure:
        lines.append(f"- 行文结构：{skill.structure}")
    if skill.evidence_policy:
        lines.append(f"- 素材使用：{skill.evidence_policy}")
    if skill.title_strategy:
        lines.append(f"- 标题策略：{skill.title_strategy}")
    if skill.cta_style:
        lines.append(f"- CTA 风格：{skill.cta_style}")
    if skill.anti_patterns:
        lines.append(f"- 明确避免：{'；'.join(skill.anti_patterns)}")

    if not lines:
        return ""
    return "## 写作策略\n\n" + "\n".join(lines)


def load_skills(skills_root: str | Path) -> list[WriterSkill]:
    """扫描 skills_root 目录，加载所有包含 SKILL.md 的子目录"""
    root = Path(skills_root)
    if not root.is_dir():
        return []

    skills: list[WriterSkill] = []
    for entry in sorted(root.iterdir()):
        if not entry.is_dir():
            continue
        skill_file = entry / "SKILL.md"
        if not skill_file.exists():
            continue

        raw = skill_file.read_text(encoding="utf-8")
        meta, body = _parse_frontmatter(raw)

        skills.append(
            WriterSkill(
                id=meta.get("name", entry.name),
                name=meta.get("name", entry.name),
                description=meta.get("description", ""),
                triggers=_normalize_list(meta.get("triggers")),
                mode=_get_od_field(meta, "mode", ""),
                platform=_get_od_field(meta, "platform", ""),
                scenario=_get_od_field(meta, "scenario", "general"),
                craft_requires=_normalize_craft_requires(meta),
                tone=str(_get_prompt_field(meta, "tone", "") or ""),
                structure=str(_get_prompt_field(meta, "structure", "") or ""),
                evidence_policy=str(_get_prompt_field(meta, "evidence_policy", "") or ""),
                title_strategy=str(_get_prompt_field(meta, "title_strategy", "") or ""),
                cta_style=str(_get_prompt_field(meta, "cta_style", "") or ""),
                anti_patterns=_normalize_list(_get_prompt_field(meta, "anti_patterns", [])),
                body=body.strip(),
                dir=str(entry),
            )
        )

    return skills


def load_craft_section(craft_dir: str | Path, slug: str) -> str:
    """加载单个 craft 规则文件"""
    path = Path(craft_dir) / f"{slug}.md"
    if not path.exists():
        return ""
    return path.read_text(encoding="utf-8").strip()


def compose_skill_prompt(
    skill: WriterSkill | None,
    craft_dir: str | Path,
) -> str:
    """组装完整的 skill prompt：strategy + skill body + craft sections

    对齐 open-design 的注入顺序：
    1. 显式写作策略（front-matter 中可配置的 prompt hints）
    2. Skill body（workflow）
    3. Craft sections（brand-agnostic 规则）
    """
    if not skill:
        return ""

    parts: list[str] = []

    strategy_block = _build_strategy_block(skill)
    if strategy_block:
        parts.append(strategy_block)

    # Skill body
    if skill.body:
        parts.append(skill.body)

    # Craft sections（注入在 skill body 之后）
    for slug in skill.craft_requires:
        craft_text = load_craft_section(craft_dir, slug)
        if craft_text:
            parts.append(f"\n---\n\n## Craft: {slug}\n\n{craft_text}")

    return "\n\n".join(parts)
