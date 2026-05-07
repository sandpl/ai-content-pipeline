"""文章全面分析服务（七步流程，参考 BestBlogs Dify Workflow）

流程：
  Step 1 - 分段处理：长文（>6000字）按 Markdown 结构切分
  Step 2 - 分段分析：对每段提取核心内容、观点、金句、标签
  Step 3 - 综合汇总：合并分段，生成一句话总结、摘要、主要观点、金句
  Step 4 - 领域分类：输出领域概率 + 主领域 + 标签（JSON）
  Step 5 - 文章评分：六维评分 0-10（JSON）
  Step 6 - 检查反思：审核分析结果准确性（Markdown）
  Step 7 - 优化改进：基于反思输出最终结构化 JSON
"""

from __future__ import annotations

import json
import re
from typing import Any

from langchain_core.language_models import BaseChatModel
from langchain_core.output_parsers import JsonOutputParser, StrOutputParser
from langchain_core.prompts import ChatPromptTemplate

from src.config import Settings
from src.llm.client import build_llm_client
from src.storage.models import Article, ArticleAnalysis
from src.utils.time import now_cst

# 超过此长度则分段处理
SEGMENT_THRESHOLD = 6000
# 每段最大字符数
MAX_SEGMENT_CHARS = 3000


# ---------------------------------------------------------------------------
# Step 1: 分段处理（纯 Python，无 LLM）
# ---------------------------------------------------------------------------

def _segment_article(content: str) -> list[str]:
    """将 Markdown 文章切分为 ≤3000 字的段落列表"""
    if len(content) <= SEGMENT_THRESHOLD:
        return [content]

    # 预处理：移除 YAML front matter
    content = re.sub(r"^---\n.*?\n---\n", "", content, flags=re.DOTALL)

    lines = content.split("\n")
    paragraphs: list[str] = []
    current = ""
    in_code_block = False

    for line in lines:
        stripped = line.strip()

        if stripped.startswith("```"):
            in_code_block = not in_code_block
            if current:
                paragraphs.append(current)
                current = ""
            paragraphs.append(line)
            continue

        if in_code_block:
            paragraphs.append(line)
            continue

        if (
            stripped.startswith(("#", ">", "-", "*", "+"))
            or re.match(r"^\d+\.", stripped)
            or stripped.startswith("|")
            or stripped == "---"
            or re.match(r"^\[.*\]:.*", stripped)
        ):
            if current:
                paragraphs.append(current)
                current = ""
            paragraphs.append(line)
        elif stripped == "":
            if current:
                paragraphs.append(current)
                current = ""
        else:
            current = (current + " " + stripped).strip() if current else stripped

    if current:
        paragraphs.append(current)

    # 合并小段落，确保不超过 MAX_SEGMENT_CHARS
    merged: list[str] = []
    buf = ""
    for para in paragraphs:
        if len(buf) + len(para) + 2 <= MAX_SEGMENT_CHARS:
            buf = (buf + "\n\n" + para).strip() if buf else para
        else:
            if buf:
                merged.append(buf)
            if len(para) > MAX_SEGMENT_CHARS:
                # 单段超长，按词切分
                words = para.split()
                tmp = ""
                for w in words:
                    if len(tmp) + len(w) + 1 <= MAX_SEGMENT_CHARS:
                        tmp = (tmp + " " + w).strip() if tmp else w
                    else:
                        merged.append(tmp)
                        tmp = w
                if tmp:
                    merged.append(tmp)
                buf = ""
            else:
                buf = para

    if buf:
        merged.append(buf)

    return merged


# ---------------------------------------------------------------------------
# Prompt 模板
# ---------------------------------------------------------------------------

_SEGMENT_SYSTEM = """\
你是一位专业的技术文章分段分析助手。\
请分析给定的文章段落，提取核心内容、主要观点、潜在金句和相关标签。\
重点关注 AI、大模型、AIGC、编程技术、产品设计、商业科技等领域。\
使用与原文相同的语言输出。"""

_SEGMENT_USER = """\
请按以下 Markdown 格式分析这段内容：

```xml
<article>
  <title>{title}</title>
  <source>{source}</source>
  <url>{url}</url>
  <paragraph_index>{index}</paragraph_index>
  <content>{paragraph}</content>
</article>
```

输出格式：

### 段落核心内容
[50-80 字简明概括]

### 主要观点（2-3 个）
- [观点 1]
- [观点 2]

### 潜在金句（1-3 句）
> [金句 1]

### 段落标签（2-4 个）
[标签 1], [标签 2], [标签 3]"""

_SYNTHESIS_SYSTEM = """\
你是一位专业的技术文章分析专家。\
请基于文章元数据和分段分析结果，进行综合分析，提供全文的总体概述。\
分析面向开发者、产品经理及技术人员，帮助快速理解文章核心内容、技术要点和应用价值。"""

_SYNTHESIS_USER = """\
请对以下文章和分段分析结果进行综合分析，使用原文相同语言输出：

```xml
<article>
  <metadata>
    <title>{title}</title>
    <source>{source}</source>
    <url>{url}</url>
  </metadata>
  <analysis>{segments_analysis}</analysis>
</article>
```

输出格式（Markdown）：

### 一句话总结
[核心内容，20-50 字]

### 文章标签（3-10 个）
[标签，按重要性排序]

### 摘要
[150-250 字，涵盖背景、核心内容、关键结论]

### 主要观点（3-5 个）
1. **[观点 1]**
   - [解释]
2. **[观点 2]**
   - [解释]

### 文章金句（3-5 句）
1. "[金句 1]"
2. "[金句 2]" """

_DOMAIN_SYSTEM = """\
你是一位专业的内容分析专家，擅长对技术文章进行分类和标签生成。\
分析文章主要领域和标签。标签应能有效组织和筛选文章。"""

_DOMAIN_USER = """\
请分析以下文章并输出领域分类和标签，格式为 JSON（只输出 JSON，不含注释和说明）。

```xml
<article>
  <metadata>
    <title>{title}</title>
    <source>{source}</source>
    <url>{url}</url>
  </metadata>
  <content>{content}</content>
  <previousAnalysis>{synthesis}</previousAnalysis>
</article>
```

输出 JSON 格式：
{{
  "article_lang": "zh 或 en（根据文章主要语言判断）",
  "domain_probabilities": {{
    "编程技术": 0,
    "AI": 0,
    "产品设计": 0,
    "商业科技": 0,
    "个人成长": 0,
    "综合": 0
  }},
  "main_domain": "概率最高的领域名称",
  "tags": ["3-8 个精准标签，优先使用具体技术/产品/概念名称"]
}}

注意：domain_probabilities 各值为整数百分比（0-100），总和为 100。"""

_SCORE_SYSTEM = """\
你是一位经验丰富的技术写作专家，负责对技术文章进行六维评分。\
评分客观、公正，并为每个维度提供简洁的评分理由。"""

_SCORE_USER = """\
请对以下文章进行六维评分，输出 JSON（只输出 JSON，不含注释）。

```xml
<article>
  <metadata>
    <title>{title}</title>
    <source>{source}</source>
    <url>{url}</url>
  </metadata>
  <content>{content}</content>
  <domainResult>{domain_result}</domainResult>
  <previousAnalysis>{synthesis}</previousAnalysis>
</article>
```

六维评分标准（每项 0-10 分）：
- score_topic（选题价值）：话题重要性、时效性、对目标读者的价值
- score_content（内容质量）：信息丰富度、准确性、完整性
- score_depth（深度分析）：是否有深入思考、独到见解、系统分析
- score_practicality（实用价值）：是否有可落地的方法、工具或建议
- score_innovation（创新程度）：是否有新颖观点、创新方法或独特视角
- score_expression（表达质量）：结构清晰度、语言流畅性、可读性

输出 JSON 格式：
{{
  "score_topic": 8,
  "score_topic_reason": "评分理由",
  "score_content": 7,
  "score_content_reason": "评分理由",
  "score_depth": 8,
  "score_depth_reason": "评分理由",
  "score_practicality": 7,
  "score_practicality_reason": "评分理由",
  "score_innovation": 6,
  "score_innovation_reason": "评分理由",
  "score_expression": 8,
  "score_expression_reason": "评分理由",
  "overall_score": 7.5,
  "overall_reason": "总体评价（50-100 字）"
}}"""

_REVIEW_SYSTEM = """\
作为资深技术文章分析审核专家，你的任务是审核初步分析结果，\
确保分析准确反映原文内容，并提供改进建议以提高分析质量。"""

_REVIEW_USER = """\
请对以下分析结果进行全面审核，输出审核建议（Markdown 格式）：

```xml
<article>
  <metadata>
    <title>{title}</title>
    <source>{source}</source>
    <url>{url}</url>
  </metadata>
  <content>{content}</content>
  <synthesisResult>{synthesis}</synthesisResult>
  <domainResult>{domain_result}</domainResult>
  <scoringResult>{scoring_result}</scoringResult>
</article>
```

输出格式（Markdown）：

### 一句话总结审核
- 评估结果：[...]
- 改进建议：[...]

### 摘要审核
- 评估结果：[...]
- 改进建议：[...]

### 主要观点和金句审核
- 评估结果：[...]
- 改进建议：[...]

### 领域和标签审核
- 评估结果：[...]
- 改进建议：[...]

### 评分审核
- 评估结果：[...]
- 调整建议：[...]

### 总体评估
- 主要优点：[...]
- 关键改进建议：[...]"""

_OPTIMIZE_SYSTEM = """\
作为技术文章分析最终优化专家，你的任务是基于初步分析和审核反馈，\
输出最终优化后的完整分析结果。\
保留所有关键信息，不要过度简化。只在有充分理由时修改原先内容。"""

_OPTIMIZE_USER = """\
请基于以下输入，结合审核反馈，输出最终优化分析结果（只输出 JSON，不含注释）。

```xml
<article>
  <metadata>
    <title>{title}</title>
    <source>{source}</source>
    <url>{url}</url>
  </metadata>
  <content>{content}</content>
  <synthesisResult>{synthesis}</synthesisResult>
  <domainResult>{domain_result}</domainResult>
  <scoringResult>{scoring_result}</scoringResult>
  <reviewFeedback>{review}</reviewFeedback>
</article>
```

输出 JSON 格式：
{{
  "article_lang": "zh 或 en",
  "one_sentence_summary": "一句话核心总结（20-50 字，与原文语言一致）",
  "summary_zh": "中文摘要（150-250 字）",
  "summary_en": "English summary (150-250 words)",
  "domain": "编程技术 / AI / 产品设计 / 商业科技 / 个人成长 / 综合",
  "domain_probabilities": {{"编程技术": 0, "AI": 0, "产品设计": 0, "商业科技": 0, "个人成长": 0, "综合": 0}},
  "tags": ["3-8 个精准标签"],
  "main_points": [
    {{"point": "核心观点（10-20 字）", "explanation": "解释（50-100 字）"}}
  ],
  "key_quotes": ["3-5 句代表性金句"],
  "score_topic": 8,
  "score_content": 7,
  "score_depth": 8,
  "score_practicality": 7,
  "score_innovation": 6,
  "score_expression": 8,
  "overall_score": 7.5,
  "improvements": "本次优化的主要改进点说明"
}}"""


# ---------------------------------------------------------------------------
# ArticleAnalyzer
# ---------------------------------------------------------------------------

class ArticleAnalyzer:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.llm: BaseChatModel = build_llm_client(
            provider=settings.llm.provider,
            model=settings.llm.model,
            api_key=settings.llm.api_key,
            base_url=settings.llm.base_url,
            temperature=settings.llm.temperature,
            request_timeout_seconds=settings.llm.request_timeout_seconds,
        )
        # 各步骤 LangChain 链
        self._segment_chain = (
            ChatPromptTemplate.from_messages([
                ("system", _SEGMENT_SYSTEM),
                ("human", _SEGMENT_USER),
            ])
            | self.llm
            | StrOutputParser()
        )
        self._synthesis_chain = (
            ChatPromptTemplate.from_messages([
                ("system", _SYNTHESIS_SYSTEM),
                ("human", _SYNTHESIS_USER),
            ])
            | self.llm
            | StrOutputParser()
        )
        self._domain_chain = (
            ChatPromptTemplate.from_messages([
                ("system", _DOMAIN_SYSTEM),
                ("human", _DOMAIN_USER),
            ])
            | self.llm
            | JsonOutputParser()
        )
        self._score_chain = (
            ChatPromptTemplate.from_messages([
                ("system", _SCORE_SYSTEM),
                ("human", _SCORE_USER),
            ])
            | self.llm
            | JsonOutputParser()
        )
        self._review_chain = (
            ChatPromptTemplate.from_messages([
                ("system", _REVIEW_SYSTEM),
                ("human", _REVIEW_USER),
            ])
            | self.llm
            | StrOutputParser()
        )
        self._optimize_chain = (
            ChatPromptTemplate.from_messages([
                ("system", _OPTIMIZE_SYSTEM),
                ("human", _OPTIMIZE_USER),
            ])
            | self.llm
            | JsonOutputParser()
        )

    def analyze(self, article: Article) -> ArticleAnalysis:
        """执行完整七步分析，返回 ArticleAnalysis 对象（未持久化）"""
        content = article.content or ""
        source_name = article.source.name if article.source else ""
        meta = {
            "title": article.title,
            "source": source_name,
            "url": article.url,
        }

        # Step 1 & 2: 分段 + 分段分析
        segments = _segment_article(content)
        if len(segments) > 1:
            segment_analyses = []
            for i, seg in enumerate(segments):
                result = self._segment_chain.invoke({
                    **meta,
                    "index": i + 1,
                    "paragraph": seg,
                })
                segment_analyses.append(result)
            segments_analysis = "\n\n---\n\n".join(segment_analyses)
        else:
            # 短文章：直接将原文作为分段分析输入（跳过分段 LLM 调用）
            segments_analysis = content

        # Step 3: 综合汇总
        synthesis: str = self._synthesis_chain.invoke({
            **meta,
            "segments_analysis": segments_analysis,
        })

        # 截取 content 用于后续步骤（避免超长 prompt）
        content_for_prompt = content[:8000] if len(content) > 8000 else content

        # Step 4: 领域分类
        domain_result: dict[str, Any] = self._domain_chain.invoke({
            **meta,
            "content": content_for_prompt,
            "synthesis": synthesis,
        })

        domain_result_str = json.dumps(domain_result, ensure_ascii=False)

        # Step 5: 文章评分
        scoring_result: dict[str, Any] = self._score_chain.invoke({
            **meta,
            "content": content_for_prompt,
            "domain_result": domain_result_str,
            "synthesis": synthesis,
        })

        scoring_result_str = json.dumps(scoring_result, ensure_ascii=False)

        # Step 6: 检查反思
        review: str = self._review_chain.invoke({
            **meta,
            "content": content_for_prompt,
            "synthesis": synthesis,
            "domain_result": domain_result_str,
            "scoring_result": scoring_result_str,
        })

        # Step 7: 优化改进
        final: dict[str, Any] = self._optimize_chain.invoke({
            **meta,
            "content": content_for_prompt,
            "synthesis": synthesis,
            "domain_result": domain_result_str,
            "scoring_result": scoring_result_str,
            "review": review,
        })

        # 构建 ArticleAnalysis 对象
        scores = final.get("scores", {})  # 兼容嵌套格式
        s_topic = final.get("score_topic") or scores.get("topic")
        s_content = final.get("score_content") or scores.get("content")
        s_depth = final.get("score_depth") or scores.get("depth")
        s_practicality = final.get("score_practicality") or scores.get("practicality")
        s_innovation = final.get("score_innovation") or scores.get("innovation")
        s_expression = final.get("score_expression") or scores.get("expression")

        score_values = [v for v in [s_topic, s_content, s_depth, s_practicality, s_innovation, s_expression] if v]
        computed_overall = round(sum(score_values) / len(score_values), 1) if score_values else None
        overall = final.get("overall_score") or computed_overall

        return ArticleAnalysis(
            article_id=article.id,
            article_lang=final.get("article_lang") or domain_result.get("article_lang"),
            one_sentence_summary=final.get("one_sentence_summary"),
            summary_zh=final.get("summary_zh"),
            summary_en=final.get("summary_en"),
            main_points=json.dumps(final.get("main_points", []), ensure_ascii=False),
            key_quotes=json.dumps(final.get("key_quotes", []), ensure_ascii=False),
            domain=final.get("domain") or domain_result.get("main_domain"),
            domain_probabilities=json.dumps(
                final.get("domain_probabilities") or domain_result.get("domain_probabilities", {}),
                ensure_ascii=False,
            ),
            tags=json.dumps(final.get("tags", []), ensure_ascii=False),
            score_topic=s_topic,
            score_content=s_content,
            score_depth=s_depth,
            score_practicality=s_practicality,
            score_innovation=s_innovation,
            score_expression=s_expression,
            overall_score=overall,
            improvements=final.get("improvements"),
            analyzed_at=now_cst(),
        )
