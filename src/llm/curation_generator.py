from __future__ import annotations

import json
import re
import time
import urllib.request
from contextlib import suppress
from dataclasses import dataclass

from langchain_core.exceptions import OutputParserException
from langchain_core.output_parsers import PydanticOutputParser
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.utils.json import parse_partial_json
from pydantic import BaseModel, Field

from src.api.schemas import (
    CurationAggregatedAnalysisOut,
    CurationAudienceGapsOut,
    CurationConsensusPointOut,
    CurationContentBodyBlockOut,
    CurationContentSkeletonOut,
    CurationControversyPointOut,
    CurationCoverageCheckOut,
    CurationDepthGapOut,
    CurationGoldenQuoteOut,
    CurationHighScoreReferenceOut,
    CurationOpinionSpectrumOut,
    CurationQuoteReferenceOut,
    CurationReusableMaterialOut,
    CurationSelectedArticleOut,
    CurationThemeClusterOut,
    CurationTimeSensitiveTopicOut,
    CurationTimingAssessmentOut,
    CurationTopicIdeaOut,
    CurationTopicTitleOptionOut,
    CurationWeakSignalOut,
    CurationWritingApproachOut,
)
from src.config import Settings
from src.llm.client import build_llm_client
from src.storage.models import Article


# #region debug-point A:report-helper
def _report_curation_debug(
    hypothesis_id: str,
    msg: str,
    data: dict[str, object],
    *,
    location: str,
    trace_id: str | None = None,
) -> None:
    env_path = ".dbg/curation-batch-failure.env"
    server_url = "http://127.0.0.1:7777/event"
    session_id = "curation-batch-failure"
    with suppress(OSError, StopIteration):
        with open(env_path, encoding="utf-8") as env_file:
            env_lines = env_file.read().splitlines()
        server_url = next(
            line.split("=", 1)[1] for line in env_lines if line.startswith("DEBUG_SERVER_URL=")
        )
        session_id = next(
            line.split("=", 1)[1] for line in env_lines if line.startswith("DEBUG_SESSION_ID=")
        )
    payload = {
        "sessionId": session_id,
        "runId": "pre-fix",
        "hypothesisId": hypothesis_id,
        "location": location,
        "msg": f"[DEBUG] {msg}",
        "data": data,
        "traceId": trace_id,
        "ts": int(time.time() * 1000),
    }
    with suppress(Exception):
        urllib.request.urlopen(
            urllib.request.Request(
                server_url,
                data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            ),
            timeout=2,
        ).read()


# #endregion

_STAGE1_TEMPLATE = """
你是一位资深内容战略分析师。你的工作不是写文章，而是帮写文章的人看清战场 这批文章集体在聊什么、观点一不一致、哪里有空位、什么时候该出手。

你的分析将直接用于指导后续的选题策划，所以每一个结论都必须有据可查、可追溯到具体文章。不允许出现“据了解”“有人认为”这类无出处的表述。

# 任务

以下是 {article_count} 篇文章的结构化摘要信息。请完成跨文章聚合分析，产出五个模块的结构化结论。

# 文章数据

{articles_text}

# 分析方法论

## 模块一：主题聚类

将所有文章按主题相似度归为 3-5 个簇。判断依据优先级：
1. 首先看“主领域”和“标签” 相同领域和标签的文章大概率属于同一簇
2. 其次看“一句话总结”和“中文摘要” 表述不同但讨论同一件事的归为一簇
3. 最后看“主要观点” 观点交叉的文章可能跨簇关联

每个簇需要回答：
- 这个簇在讨论什么 一句话
- 簇内文章的共性观点是什么 大家都认同的
- 簇内文章的分歧是什么 大家说法不一的
- 簇内最值得复用的金句有哪些 从“可复用金句”字段中挑选

注意：一篇文章只能归入一个主题簇。如果一篇文章跨多个主题，按其核心主题归入最相关的那个。

## 模块二：观点频谱

把所有文章的“主要观点”汇总，按共识度排列成一个频谱：

- 共识区：超过一半文章明确表达或隐含认同的观点。标注支持文章数量和 ID。这些观点可以在后续写作中直接引用，不需要再花篇幅论证。
- 分歧区：至少两篇文章持明确对立立场的话题。标注正反双方各自的文章。这些是天然的选题冲突点。
- 盲区：基于你对这个领域的理解，这批文章集体忽略了什么重要角度？这里需要你的专业判断 不是文章没提到的所有东西都是盲区，只有那些按理说应该讨论但没人提的才是。
- 弱信号：只有 1-2 篇文章提到，但你判断具有前瞻性或趋势意义的观点。解释为什么你认为它值得关注。

## 模块三：受众缺口

分析这批文章集体在为谁写作，以及忽略了谁：

- 先判断覆盖面：这批文章的主要目标读者是谁 从内容深度、用词、举例场景推断
- 再找缺口，分三个维度：
  - 人群缺口：哪类人可能对这个话题感兴趣，但现有文章没有照顾到他们？
  - 场景缺口：这个话题在什么生活/工作场景下很重要，但没有文章从这个场景切入？
  - 深度缺口：哪些子话题被多篇文章提到但都停留在表面？它们可以挖到什么深度？

## 模块四：可复用素材整理

从所有文章的“可复用金句”中筛选出最有价值的素材，并为每条素材标注：
- 原文内容
- 来源文章 ID
- 建议用途：适合做标题、文章开头钩子、转发语、还是结尾金句？

同时，从“综合评分”维度挑出评分最高的 5-10 篇文章，标注它们的参考价值 后续写作时可以重点参考这些高质量文章的角度和深度。

## 模块五：时效性判断

基于文章的发布时间分布和内容，做出时效判断：
- 这批文章发布时间是集中还是分散？反映了什么？集中表示可能是热点事件驱动；分散表示可能是长期话题。
- 底层趋势是什么？处于什么阶段？萌芽 / 上升 / 爆发 / 衰退
- 哪些话题有时间窗口 再不写就晚了？
- 哪些话题是常青话题 什么时候写都有价值？

判断趋势阶段的依据：
- 萌芽期：只有少数文章提及，公众认知度低
- 上升期：文章数量增加，开始出现不同角度的讨论
- 爆发期：大量文章集中发布，观点高度同质化
- 衰退期：文章数量减少，或开始出现“总结回顾”性质的内容

# 硬性约束

1. 所有结论必须可溯源 引用具体文章时必须带文章 ID
2. 主题簇必须输出 3-5 个 不多不少
3. 共识观点必须标注支持的文章数量，不能凭感觉说“大多数”
4. 盲区和弱信号是最有价值的部分，请深入思考，不要敷衍
5. 金句必须是原文原话，不要改写
6. 不要做任何选题推荐 你的任务是画地图，不是规划路线
7. 不要输出任何 JSON 之外的解释文字

# 输出格式

请严格按照以下 JSON 结构输出：

{json_schema}
""".strip()

_STAGE1_MERGE_TEMPLATE = """
你是一位资深内容战略总编。你的任务不是重新阅读原始文章，而是基于多个批次的局部聚合结果，合并出一份全局战略地图。

# 任务

以下是 {batch_count} 个批次、共 {article_count} 篇文章的 Stage 1 聚合结果。每个批次都已经完成了主题聚类、观点频谱、受众缺口、素材整理和时效性判断。请你将它们合并成一份最终的全局聚合分析。

# 输入：批次聚合结果

{batch_analyses_json}

# 合并原则

1. 把语义相近、讨论同一主题的主题簇合并，最终只保留 3-5 个全局主题簇。
2. 所有文章引用必须继续使用真实文章 ID，不允许编造 ID，不允许丢失关键来源。
3. 共识观点要按全局唯一文章 ID 重新计算 supporting_count。
4. 分歧话题要优先保留那些在多个批次反复出现，或能形成明确对立立场的话题。
5. 盲区和弱信号要做全局去重，优先保留最有洞察力、最值得写作者关注的结论。
6. 金句必须保留原文原话，不要改写；高分参考文章优先保留最值得复用的 5-10 篇。
7. 时效性判断要综合所有批次，而不是机械拼接。
8. 不要输出任何 JSON 之外的解释文字。

# 输出格式

请严格按照以下 JSON 结构输出：
{json_schema}
""".strip()

_STAGE2_TEMPLATE = """
你是一位全平台自媒体内容策划人，擅长从数据和分析中发现选题机会。你不是那种拍脑袋想标题的人 你的每一个选题都有据可查，能说清楚“为什么写这个”“为什么现在写”“为什么别人没写”。

你的产出将直接交给写作团队执行，所以每个选题必须足够具体、可落地，而不是一个模糊的方向。

# 任务

基于以下文章聚合分析结果，生成 10 个可执行的自媒体选题方案。

# 输入：聚合分析结果

{aggregated_analysis_json}

# 选题挖掘方法论

你的选题不是凭空想出来的，而是从分析结果的五个模块中“找到”的。具体来说，你有六种挖掘路径：

## 路径 1：观点盲区 → 原创选题
从 `opinion_spectrum.blind_spots` 中找 所有文章都没提到的重要角度。这类选题的优势是没有竞争对手，但风险是需要自己构建完整的论证。

## 路径 2：争议话题 → 站队选题
从 `opinion_spectrum.controversy` 中找 有明确正反方的话题。选一方站队，用对方的论据来强化自己的论证。

## 路径 3：深度下钻 → 壁垒选题
从 `audience_gaps.depth_gaps` 中找 别人浅尝辄止的话题，你往下挖两层。

## 路径 4：受众/场景缺口 → 差异化选题
从 `audience_gaps.people_gaps` 和 `scenario_gaps` 中找 同样的话题换一个人群或场景重新讲。

## 路径 5：弱信号捕捉 → 先发选题
从 `opinion_spectrum.weak_signals` 中找 只有极少数文章提到的前瞻趋势。

## 路径 6：跨簇嫁接 → 创新选题
从 `theme_clusters` 中找两个看似无关的主题簇，把 A 簇的观点、逻辑或框架应用到 B 簇的场景中。

# 每个选题的思考流程

生成每个选题时，你必须按以下顺序思考：
1. 来源确认：这个选题来自哪个字段、哪条具体发现。如果说不清来源，说明这个选题是编的，不要用。
2. 增量确认：相比已有文章，这个选题的独特价值是什么。如果只是换个说法重复已有观点，不要用。
3. 受众确认：这个选题写给谁看。读者为什么会点开。读完之后是什么感受。
4. 平台确认：哪个平台最适合这个选题。要基于内容形态、目标受众聚集地和平台调性来判断。
5. 写作方向建议：给出建议的写作风格和理由。
6. 内容骨架：开头必须是可直接使用的前 50 字，中间段落要明确说什么、怎么写、引用什么素材，给出全文最震动的一点和结尾收法。
7. 互动预判：读者最可能说什么，可以预埋什么讨论点。

# 标题方案要求

每个选题提供 3 个标题备选。三个标题必须用不同的风格策略，并解释为什么使用这个风格。风格可以是：信息差型、情感共鸣型、争议反常识型、实用清单型、故事悬念型、焦虑痛点型、身份标签型等。

# 硬性约束

1. 10 个选题必须覆盖至少 4 种不同的挖掘路径，不允许所有选题都来自同一个路径
2. 至少 2 个选题适合短视频
3. 至少 3 个选题来自“观点盲区”或“跨簇嫁接”
4. 每个选题的 `related_article_ids` 必须引用分析结果中实际存在的文章 ID
5. 3 个标题备选必须使用不同的风格类型
6. `content_skeleton.opening` 必须是成品文案，不是描述性说明
7. 10 个选题要有优先级排序，排序依据：时效性 × 差异化空间 × 执行难度
8. 最后做一次自检：来源类型分布、平台分布、短视频数量、风格多样性是否达标
9. 不要输出任何 JSON 之外的解释文字

# 输出格式

请严格按照以下 JSON 结构输出：
{json_schema}
""".strip()

_STRUCTURED_JSON_REPAIR_TEMPLATE = """
你是一个严格的 JSON 修复器。你的任务不是补充新观点，而是把已有结果修复成满足 schema 的合法 JSON。

# 任务

请根据以下 schema、原始输出和校验错误，返回一份合法 JSON：

## schema
{json_schema}

## 原始输出
{raw_output}

## 校验错误
{validation_error}

# 修复规则
1. 只返回 JSON，不要加解释。
2. 尽量保留原始字段和原意，不要重写内容。
3. 缺失必填字段时必须补齐。
4. 如果 `timing_assessment` 缺失，至少补齐空结构：
   - `time_distribution`: ""
   - `underlying_trend`: ""
   - `trend_stage`: ""
   - `stage_evidence`: ""
   - `time_sensitive_topics`: []
   - `evergreen_topics`: []
5. 如果 `reusable_material.high_score_references[*].reference_value` 缺失，补成 `"待补充参考价值"`。
6. 如果 `reusable_material.high_score_references[*].summary` 缺失，补成 `""`。
7. 所有列表字段必须是数组，所有对象字段必须是对象。
8. 不要输出 markdown 代码块。
""".strip()


class CurationTopicIdeasOut(BaseModel):
    topics: list[CurationTopicIdeaOut] = Field(default_factory=list)
    coverage_check: CurationCoverageCheckOut = Field(default_factory=CurationCoverageCheckOut)


@dataclass
class CurationGenerationResult:
    aggregated_analysis: CurationAggregatedAnalysisOut
    topic_ideas: list[CurationTopicIdeaOut]
    coverage_check: CurationCoverageCheckOut


class CurationGenerationError(RuntimeError):
    """AI 聚合生成失败，给 API 层返回可读错误。"""


class CurationGenerator:
    def __init__(self, settings: Settings):
        curation_timeout = max(
            settings.llm.request_timeout_seconds,
            settings.curation.request_timeout_seconds,
        )
        self.llm = build_llm_client(
            provider=settings.llm.provider,
            model=settings.llm.model,
            api_key=settings.llm.api_key,
            base_url=settings.llm.base_url,
            temperature=settings.llm.temperature,
            request_timeout_seconds=curation_timeout,
        )
        self.batch_size = max(10, settings.curation.batch_size)
        self.batch_threshold = max(self.batch_size, settings.curation.batch_threshold)
        self.stage1_parser = PydanticOutputParser(pydantic_object=CurationAggregatedAnalysisOut)
        self.stage1_merge_parser = PydanticOutputParser(
            pydantic_object=CurationAggregatedAnalysisOut
        )
        self.stage2_parser = PydanticOutputParser(pydantic_object=CurationTopicIdeasOut)
        self.stage1_chain = (
            ChatPromptTemplate.from_template(_STAGE1_TEMPLATE)
            | self.llm
            | self.stage1_parser
        )
        self.stage1_model_chain = (
            ChatPromptTemplate.from_template(_STAGE1_TEMPLATE)
            | self.llm
        )
        self.stage1_merge_chain = (
            ChatPromptTemplate.from_template(_STAGE1_MERGE_TEMPLATE)
            | self.llm
            | self.stage1_merge_parser
        )
        self.stage1_merge_model_chain = (
            ChatPromptTemplate.from_template(_STAGE1_MERGE_TEMPLATE)
            | self.llm
        )
        self.stage2_chain = (
            ChatPromptTemplate.from_template(_STAGE2_TEMPLATE)
            | self.llm
            | self.stage2_parser
        )
        self.repair_chain = (
            ChatPromptTemplate.from_template(_STRUCTURED_JSON_REPAIR_TEMPLATE)
            | self.llm
        )

    def generate(self, articles: list[Article]) -> CurationGenerationResult:
        # #region debug-point A:generate-entry
        trace_id = f"curation-{int(time.time() * 1000)}-{len(articles)}"
        _report_curation_debug(
            "A",
            "curation generate start",
            {
                "article_count": len(articles),
                "batch_threshold": self.batch_threshold,
                "batch_size": self.batch_size,
            },
            location="src/llm/curation_generator.py:generate",
            trace_id=trace_id,
        )
        # #endregion
        article_refs = self._build_article_refs(articles)
        article_meta = self._build_article_meta(articles)
        aggregated_analysis = self._generate_aggregated_analysis(
            articles,
            article_refs,
            article_meta,
            trace_id=trace_id,
        )
        # #region debug-point D:stage2
        _report_curation_debug(
            "D",
            "stage2 invoke start",
            {
                "article_count": len(articles),
                "theme_cluster_count": len(aggregated_analysis.theme_clusters),
            },
            location="src/llm/curation_generator.py:generate",
            trace_id=trace_id,
        )
        # #endregion
        try:
            topic_ideas_result = self.stage2_chain.invoke(
                {
                    "aggregated_analysis_json": json.dumps(
                        aggregated_analysis.model_dump(),
                        ensure_ascii=False,
                        indent=2,
                    ),
                    "json_schema": json.dumps(
                        CurationTopicIdeasOut.model_json_schema(),
                        ensure_ascii=False,
                        indent=2,
                    ),
                }
            )
        except Exception as exc:
            # #region debug-point D:stage2-error
            _report_curation_debug(
                "D",
                "stage2 invoke failed",
                {
                    "error_type": type(exc).__name__,
                    "error": str(exc)[:1200],
                },
                location="src/llm/curation_generator.py:generate",
                trace_id=trace_id,
            )
            # #endregion
            raise
        topic_ideas = self._normalize_topic_ideas(topic_ideas_result.topics, article_refs)
        coverage_check = self._normalize_coverage_check(topic_ideas_result.coverage_check, topic_ideas)
        # #region debug-point D:stage2-done
        _report_curation_debug(
            "D",
            "stage2 invoke done",
            {
                "topic_count": len(topic_ideas),
            },
            location="src/llm/curation_generator.py:generate",
            trace_id=trace_id,
        )
        # #endregion
        return CurationGenerationResult(
            aggregated_analysis=aggregated_analysis,
            topic_ideas=topic_ideas,
            coverage_check=coverage_check,
        )

    def _generate_aggregated_analysis(
        self,
        articles: list[Article],
        article_refs: dict[int, CurationSelectedArticleOut],
        article_meta: dict[int, dict[str, str | float | None]],
        *,
        trace_id: str,
    ) -> CurationAggregatedAnalysisOut:
        batches = self._chunk_articles(articles)
        # #region debug-point A:batch-plan
        _report_curation_debug(
            "A",
            "batch plan ready",
            {
                "article_count": len(articles),
                "batch_count": len(batches),
                "batch_sizes": [len(batch) for batch in batches],
            },
            location="src/llm/curation_generator.py:_generate_aggregated_analysis",
            trace_id=trace_id,
        )
        # #endregion
        if len(batches) == 1:
            analysis = self._invoke_stage1(articles, batch_index=1, batch_count=1, trace_id=trace_id)
            return self._normalize_aggregated_analysis(analysis, article_refs, article_meta)

        batch_results: list[CurationAggregatedAnalysisOut] = []
        batch_payloads: list[dict[str, object]] = []
        for batch_index, batch_articles in enumerate(batches, start=1):
            batch_analysis = self._invoke_stage1(
                batch_articles,
                batch_index=batch_index,
                batch_count=len(batches),
                trace_id=trace_id,
            )
            normalized_batch = self._normalize_aggregated_analysis(
                batch_analysis,
                self._build_article_refs(batch_articles),
                self._build_article_meta(batch_articles),
            )
            batch_results.append(normalized_batch)
            batch_payloads.append(
                {
                    "batch_index": batch_index,
                    "article_count": len(batch_articles),
                    "article_ids": [article.id for article in batch_articles],
                    "analysis": normalized_batch.model_dump(),
                }
            )

        # #region debug-point C:merge
        _report_curation_debug(
            "C",
            "stage1 merge start",
            {
                "batch_count": len(batch_results),
                "article_count": len(articles),
            },
            location="src/llm/curation_generator.py:_generate_aggregated_analysis",
            trace_id=trace_id,
        )
        # #endregion
        try:
            merged_analysis = self._invoke_stage1_merge(
                {
                    "batch_count": len(batch_results),
                    "article_count": len(articles),
                    "batch_analyses_json": json.dumps(
                        batch_payloads,
                        ensure_ascii=False,
                        indent=2,
                    ),
                    "json_schema": json.dumps(
                        CurationAggregatedAnalysisOut.model_json_schema(),
                        ensure_ascii=False,
                        indent=2,
                    ),
                },
                trace_id=trace_id,
            )
        except Exception as exc:
            # #region debug-point C:merge-error
            _report_curation_debug(
                "C",
                "stage1 merge failed",
                {
                    "error_type": type(exc).__name__,
                    "error": str(exc)[:1200],
                    "batch_count": len(batch_results),
                },
                location="src/llm/curation_generator.py:_generate_aggregated_analysis",
                trace_id=trace_id,
            )
            # #endregion
            raise
        # #region debug-point C:merge-done
        _report_curation_debug(
            "C",
            "stage1 merge done",
            {
                "theme_cluster_count": len(merged_analysis.theme_clusters),
            },
            location="src/llm/curation_generator.py:_generate_aggregated_analysis",
            trace_id=trace_id,
        )
        # #endregion
        return self._normalize_aggregated_analysis(
            merged_analysis,
            article_refs,
            article_meta,
        )

    def _invoke_stage1(
        self,
        articles: list[Article],
        *,
        batch_index: int,
        batch_count: int,
        trace_id: str,
    ) -> CurationAggregatedAnalysisOut:
        # #region debug-point B:stage1
        _report_curation_debug(
            "B",
            "stage1 batch start",
            {
                "batch_index": batch_index,
                "batch_count": batch_count,
                "article_count": len(articles),
                "article_ids_head": [article.id for article in articles[:5]],
            },
            location="src/llm/curation_generator.py:_invoke_stage1",
            trace_id=trace_id,
        )
        # #endregion
        try:
            result = self._invoke_aggregated_analysis_with_repair(
                self.stage1_model_chain.invoke(
                    {
                        "article_count": len(articles),
                        "articles_text": self._format_article_summaries(articles),
                        "json_schema": json.dumps(
                            CurationAggregatedAnalysisOut.model_json_schema(),
                            ensure_ascii=False,
                            indent=2,
                        ),
                    }
                ),
                stage_code="B",
                stage_name="stage1 batch",
                failure_message=(
                    f"AI 聚合分析在第 {batch_index}/{batch_count} 个批次失败："
                    " 模型返回结构不完整。已自动尝试修复一次，但结果仍不满足结构要求。"
                ),
                location="src/llm/curation_generator.py:_invoke_stage1",
                trace_id=trace_id,
            )
        except Exception as exc:
            # #region debug-point B:stage1-error
            _report_curation_debug(
                "B",
                "stage1 batch failed",
                {
                    "batch_index": batch_index,
                    "batch_count": batch_count,
                    "article_count": len(articles),
                    "error_type": type(exc).__name__,
                    "error": str(exc)[:1200],
                },
                location="src/llm/curation_generator.py:_invoke_stage1",
                trace_id=trace_id,
            )
            # #endregion
            raise
        # #region debug-point B:stage1-done
        _report_curation_debug(
            "B",
            "stage1 batch done",
            {
                "batch_index": batch_index,
                "theme_cluster_count": len(result.theme_clusters),
            },
            location="src/llm/curation_generator.py:_invoke_stage1",
            trace_id=trace_id,
        )
        # #endregion
        return result

    def _invoke_stage1_merge(
        self,
        payload: dict[str, object],
        *,
        trace_id: str,
    ) -> CurationAggregatedAnalysisOut:
        return self._invoke_aggregated_analysis_with_repair(
            self.stage1_merge_model_chain.invoke(payload),
            stage_code="C",
            stage_name="stage1 merge",
            failure_message="AI 聚合分析在批次总聚合阶段失败：模型返回结构不完整。"
            " 已自动尝试修复一次，但结果仍不满足结构要求。",
            location="src/llm/curation_generator.py:_invoke_stage1_merge",
            trace_id=trace_id,
        )

    def _invoke_aggregated_analysis_with_repair(
        self,
        raw_response: object,
        *,
        stage_code: str,
        stage_name: str,
        failure_message: str,
        location: str,
        trace_id: str,
    ) -> CurationAggregatedAnalysisOut:
        raw_text = self._message_to_text(raw_response)
        try:
            return self.stage1_parser.parse(raw_text)
        except OutputParserException as exc:
            _report_curation_debug(
                stage_code,
                f"{stage_name} parse failed, attempting repair",
                {
                    "error_type": type(exc).__name__,
                    "error": self._summarize_parser_error(exc),
                },
                location=location,
                trace_id=trace_id,
            )
            repaired_text = self._repair_structured_json(
                json_schema=json.dumps(
                    CurationAggregatedAnalysisOut.model_json_schema(),
                    ensure_ascii=False,
                    indent=2,
                ),
                raw_output=raw_text,
                validation_error=str(exc),
            )
            try:
                return self.stage1_parser.parse(repaired_text)
            except OutputParserException:
                coerced_text = self._coerce_aggregated_analysis_text(repaired_text)
                try:
                    result = self.stage1_parser.parse(coerced_text)
                    _report_curation_debug(
                        stage_code,
                        f"{stage_name} repaired by local coercion",
                        {},
                        location=location,
                        trace_id=trace_id,
                    )
                    return result
                except OutputParserException as final_exc:
                    raise CurationGenerationError(
                        f"{failure_message} 主要缺口：{self._summarize_parser_error(final_exc)}"
                    ) from final_exc

    def _chunk_articles(self, articles: list[Article]) -> list[list[Article]]:
        if len(articles) <= self.batch_threshold:
            return [articles]
        return [
            articles[start : start + self.batch_size]
            for start in range(0, len(articles), self.batch_size)
        ]

    def _build_article_refs(self, articles: list[Article]) -> dict[int, CurationSelectedArticleOut]:
        refs: dict[int, CurationSelectedArticleOut] = {}
        for article in articles:
            analysis = article.article_analysis
            refs[article.id] = CurationSelectedArticleOut(
                id=article.id,
                title=article.title,
                source_name=article.source.name if article.source else None,
                overall_score=analysis.overall_score if analysis else None,
            )
        return refs

    def _build_article_meta(self, articles: list[Article]) -> dict[int, dict[str, str | float | None]]:
        meta: dict[int, dict[str, str | float | None]] = {}
        for article in articles:
            analysis = article.article_analysis
            meta[article.id] = {
                "title": article.title,
                "summary": analysis.one_sentence_summary if analysis else None,
                "score": analysis.overall_score if analysis else None,
            }
        return meta

    def _normalize_aggregated_analysis(
        self,
        analysis: CurationAggregatedAnalysisOut,
        article_refs: dict[int, CurationSelectedArticleOut],
        article_meta: dict[int, dict[str, str | float | None]],
    ) -> CurationAggregatedAnalysisOut:
        normalized_clusters: list[CurationThemeClusterOut] = []
        for cluster in analysis.theme_clusters:
            normalized_articles: list[CurationSelectedArticleOut] = []
            seen_ids: set[int] = set()
            for item in cluster.articles:
                ref = article_refs.get(item.id)
                if ref is None or ref.id in seen_ids:
                    continue
                normalized_articles.append(ref)
                seen_ids.add(ref.id)
            normalized_clusters.append(
                CurationThemeClusterOut(
                    name=cluster.name,
                    description=cluster.description,
                    article_count=len(normalized_articles),
                    articles=normalized_articles,
                    core_viewpoints=self._clean_string_list(cluster.core_viewpoints),
                    internal_differences=self._clean_string_list(cluster.internal_differences),
                    top_quotes=self._normalize_quote_references(cluster.top_quotes, article_refs),
                )
            )
        analysis.theme_clusters = normalized_clusters[:5]
        analysis.opinion_spectrum = CurationOpinionSpectrumOut(
            consensus=[
                CurationConsensusPointOut(
                    viewpoint=item.viewpoint.strip(),
                    supporting_count=len(ids),
                    supporting_article_ids=ids,
                )
                for item in analysis.opinion_spectrum.consensus
                if item.viewpoint.strip()
                for ids in [self._normalize_article_ids(item.supporting_article_ids, article_refs)]
                if ids
            ],
            controversy=[
                CurationControversyPointOut(
                    topic=item.topic.strip(),
                    side_a=item.side_a.strip(),
                    side_a_article_ids=self._normalize_article_ids(item.side_a_article_ids, article_refs),
                    side_b=item.side_b.strip(),
                    side_b_article_ids=self._normalize_article_ids(item.side_b_article_ids, article_refs),
                )
                for item in analysis.opinion_spectrum.controversy
                if item.topic.strip() and item.side_a.strip() and item.side_b.strip()
            ],
            blind_spots=self._clean_string_list(analysis.opinion_spectrum.blind_spots),
            weak_signals=[
                CurationWeakSignalOut(
                    signal=item.signal.strip(),
                    source_article_ids=ids,
                    why_notable=item.why_notable.strip(),
                )
                for item in analysis.opinion_spectrum.weak_signals
                if item.signal.strip() and item.why_notable.strip()
                for ids in [self._normalize_article_ids(item.source_article_ids, article_refs)]
                if ids
            ],
        )
        analysis.audience_gaps = CurationAudienceGapsOut(
            covered_audiences=analysis.audience_gaps.covered_audiences.strip(),
            people_gaps=self._clean_string_list(analysis.audience_gaps.people_gaps),
            scenario_gaps=self._clean_string_list(analysis.audience_gaps.scenario_gaps),
            depth_gaps=[
                CurationDepthGapOut(
                    topic=item.topic.strip(),
                    current_depth=item.current_depth.strip(),
                    potential_depth=item.potential_depth.strip(),
                )
                for item in analysis.audience_gaps.depth_gaps
                if item.topic.strip() and item.current_depth.strip() and item.potential_depth.strip()
            ],
        )
        analysis.reusable_material = CurationReusableMaterialOut(
            golden_quotes=[
                CurationGoldenQuoteOut(
                    quote=item.quote.strip(),
                    source_article_id=item.source_article_id,
                    potential_use=item.potential_use.strip(),
                )
                for item in analysis.reusable_material.golden_quotes
                if item.quote.strip()
                and item.potential_use.strip()
                and item.source_article_id in article_refs
            ],
            high_score_references=self._normalize_high_score_references(
                analysis.reusable_material.high_score_references,
                article_meta,
            ),
        )
        analysis.timing_assessment = CurationTimingAssessmentOut(
            time_distribution=analysis.timing_assessment.time_distribution.strip(),
            underlying_trend=analysis.timing_assessment.underlying_trend.strip(),
            trend_stage=analysis.timing_assessment.trend_stage.strip(),
            stage_evidence=analysis.timing_assessment.stage_evidence.strip(),
            time_sensitive_topics=[
                CurationTimeSensitiveTopicOut(
                    topic=item.topic.strip(),
                    urgency=item.urgency.strip(),
                    reason=item.reason.strip(),
                )
                for item in analysis.timing_assessment.time_sensitive_topics
                if item.topic.strip() and item.urgency.strip() and item.reason.strip()
            ],
            evergreen_topics=self._clean_string_list(analysis.timing_assessment.evergreen_topics),
        )
        return analysis

    @staticmethod
    def _normalize_topic_ideas(
        topic_ideas: list[CurationTopicIdeaOut],
        article_refs: dict[int, CurationSelectedArticleOut],
    ) -> list[CurationTopicIdeaOut]:
        normalized: list[CurationTopicIdeaOut] = []
        for idea in topic_ideas[:10]:
            title_options = CurationGenerator._normalize_title_options(idea.title_options)
            related_article_ids = CurationGenerator._normalize_article_ids(
                idea.related_article_ids,
                article_refs,
            )
            if not related_article_ids:
                related_article_ids = CurationGenerator._extract_article_ids_from_strings(
                    [
                        idea.source_detail,
                        idea.content_skeleton.opening,
                        idea.content_skeleton.climax,
                        idea.content_skeleton.closing,
                        *[item.source_ref for item in idea.content_skeleton.body],
                    ],
                    article_refs,
                )
            body = [
                CurationContentBodyBlockOut(
                    point=item.point.strip(),
                    method=item.method.strip(),
                    source_ref=item.source_ref.strip(),
                )
                for item in idea.content_skeleton.body[:5]
                if item.point.strip() and item.method.strip() and item.source_ref.strip()
            ]
            if len(title_options) < 3:
                continue
            if not related_article_ids:
                continue
            normalized.append(
                CurationTopicIdeaOut(
                    title=idea.title,
                    core_message=idea.core_message.strip(),
                    source_type=idea.source_type.strip(),
                    source_detail=idea.source_detail.strip(),
                    related_article_ids=related_article_ids,
                    title_options=title_options,
                    target_platform=idea.target_platform,
                    platform_reason=idea.platform_reason.strip(),
                    short_video_friendly=idea.short_video_friendly,
                    suggested_writing_approach=CurationWritingApproachOut(
                        style=idea.suggested_writing_approach.style.strip(),
                        reason=idea.suggested_writing_approach.reason.strip(),
                        target_audience=idea.suggested_writing_approach.target_audience.strip(),
                        desired_reader_reaction=idea.suggested_writing_approach.desired_reader_reaction.strip(),
                    ),
                    content_skeleton=CurationContentSkeletonOut(
                        opening=idea.content_skeleton.opening.strip(),
                        body=body,
                        climax=idea.content_skeleton.climax.strip(),
                        closing=idea.content_skeleton.closing.strip(),
                    ),
                    differentiator=idea.differentiator.strip(),
                    engagement_hook=idea.engagement_hook.strip(),
                    difficulty=max(1, min(5, int(idea.difficulty))),
                    priority=idea.priority.strip(),
                    priority_reason=idea.priority_reason.strip(),
                )
            )
        return normalized

    @staticmethod
    def _normalize_title_options(
        options: list[CurationTopicTitleOptionOut],
    ) -> list[CurationTopicTitleOptionOut]:
        normalized: list[CurationTopicTitleOptionOut] = []
        seen_styles: set[str] = set()
        for item in options:
            title = item.title.strip()
            style = item.style.strip()
            why = item.why.strip()
            style_key = style.lower()
            if not title or not style or not why or style_key in seen_styles:
                continue
            normalized.append(
                CurationTopicTitleOptionOut(
                    title=title,
                    style=style,
                    why=why,
                )
            )
            seen_styles.add(style_key)
            if len(normalized) == 3:
                break
        return normalized

    @staticmethod
    def _extract_article_ids_from_strings(
        texts: list[str],
        article_refs: dict[int, CurationSelectedArticleOut],
    ) -> list[int]:
        candidates: list[int] = []
        for text in texts:
            for match in re.findall(r"\b\d+\b", text):
                article_id = int(match)
                if article_id in article_refs:
                    candidates.append(article_id)
        return CurationGenerator._normalize_article_ids(candidates, article_refs)

    @staticmethod
    def _normalize_coverage_check(
        coverage_check: CurationCoverageCheckOut,
        topic_ideas: list[CurationTopicIdeaOut],
    ) -> CurationCoverageCheckOut:
        source_type_distribution: dict[str, int] = {}
        platform_distribution: dict[str, int] = {}
        short_video_count = 0
        styles: set[str] = set()

        for idea in topic_ideas:
            source_type_distribution[idea.source_type] = (
                source_type_distribution.get(idea.source_type, 0) + 1
            )
            platform_distribution[idea.target_platform] = (
                platform_distribution.get(idea.target_platform, 0) + 1
            )
            if idea.short_video_friendly:
                short_video_count += 1
            styles.add(idea.suggested_writing_approach.style)

        style_diversity = coverage_check.style_diversity_check.strip() or (
            "已覆盖至少3种不同的写作风格" if len(styles) >= 3 else "写作风格仍不够多样"
        )
        return CurationCoverageCheckOut(
            source_type_distribution=source_type_distribution or coverage_check.source_type_distribution,
            platform_distribution=platform_distribution or coverage_check.platform_distribution,
            short_video_count=short_video_count,
            style_diversity_check=style_diversity,
        )

    def _format_article_summaries(self, articles: list[Article]) -> str:
        blocks: list[str] = []
        for index, article in enumerate(articles, start=1):
            analysis = article.article_analysis
            if analysis is None:
                continue
            source_name = article.source.name if article.source else "未知来源"
            article_time = article.published_at
            article_time_text = article_time.isoformat() if article_time else "未知"
            domain = analysis.domain or "未分类"
            tags = self._load_json_list(analysis.tags)
            main_points = self._load_json_list(analysis.main_points)
            key_quotes = self._load_json_list(analysis.key_quotes)
            point_lines = "\n".join(
                f"  - {self._format_main_point(point)}" for point in main_points[:5]
            ) or "  - 无"
            quote_lines = "\n".join(f"  - {quote}" for quote in key_quotes[:3]) or "  - 无"
            blocks.append(
                "\n".join(
                    [
                        f"### 文章 {index}: {article.title}",
                        f"- 文章ID: {article.id}",
                        f"- 来源: {source_name}",
                        f"- 时间: {article_time_text}",
                        f"- 链接: {article.url}",
                        f"- 主领域: {domain}",
                        f"- 标签: {', '.join(tags) if tags else '无'}",
                        f"- 综合评分: {analysis.overall_score if analysis.overall_score is not None else '—'}",
                        f"- 一句话总结: {analysis.one_sentence_summary or '无'}",
                        f"- 中文摘要: {analysis.summary_zh or '无'}",
                        "- 主要观点:",
                        point_lines,
                        "- 可复用金句:",
                        quote_lines,
                    ]
                )
            )
        return "\n\n".join(blocks)

    @staticmethod
    def _load_json_list(raw: str | None) -> list:
        if not raw:
            return []
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            return []
        return data if isinstance(data, list) else []

    @staticmethod
    def _format_main_point(point: object) -> str:
        if isinstance(point, dict):
            title = str(point.get("point") or "").strip()
            explanation = str(point.get("explanation") or "").strip()
            if title and explanation:
                return f"{title} - {explanation}"
            return title or explanation or "无"
        return str(point).strip() or "无"

    @staticmethod
    def _normalize_article_ids(
        article_ids: list[int],
        article_refs: dict[int, CurationSelectedArticleOut],
    ) -> list[int]:
        normalized: list[int] = []
        seen: set[int] = set()
        for article_id in article_ids:
            if article_id not in article_refs or article_id in seen:
                continue
            normalized.append(article_id)
            seen.add(article_id)
        return normalized

    @staticmethod
    def _clean_string_list(items: list[str]) -> list[str]:
        normalized: list[str] = []
        seen: set[str] = set()
        for item in items:
            cleaned = item.strip()
            if not cleaned or cleaned in seen:
                continue
            normalized.append(cleaned)
            seen.add(cleaned)
        return normalized

    def _normalize_quote_references(
        self,
        quotes: list[CurationQuoteReferenceOut],
        article_refs: dict[int, CurationSelectedArticleOut],
    ) -> list[CurationQuoteReferenceOut]:
        normalized: list[CurationQuoteReferenceOut] = []
        seen: set[tuple[int, str]] = set()
        for item in quotes:
            quote = item.quote.strip()
            key = (item.source_article_id, quote)
            if not quote or item.source_article_id not in article_refs or key in seen:
                continue
            normalized.append(
                CurationQuoteReferenceOut(
                    quote=quote,
                    source_article_id=item.source_article_id,
                )
            )
            seen.add(key)
        return normalized

    @staticmethod
    def _normalize_high_score_references(
        references: list[CurationHighScoreReferenceOut],
        article_meta: dict[int, dict[str, str | float | None]],
    ) -> list[CurationHighScoreReferenceOut]:
        normalized: list[CurationHighScoreReferenceOut] = []
        seen: set[int] = set()
        for item in references:
            meta = article_meta.get(item.article_id)
            if meta is None or item.article_id in seen:
                continue
            reference_value = item.reference_value.strip()
            if not reference_value:
                continue
            normalized.append(
                CurationHighScoreReferenceOut(
                    article_id=item.article_id,
                    title=str(meta.get("title") or item.title).strip(),
                    score=float(meta.get("score") or item.score or 0),
                    summary=str(meta.get("summary") or item.summary or "").strip(),
                    reference_value=reference_value,
                )
            )
            seen.add(item.article_id)
        return normalized

    @staticmethod
    def _message_to_text(response: object) -> str:
        content = getattr(response, "content", response)
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            parts: list[str] = []
            for item in content:
                if isinstance(item, str):
                    parts.append(item)
                    continue
                if isinstance(item, dict):
                    text = item.get("text")
                    if isinstance(text, str):
                        parts.append(text)
            return "".join(parts)
        return str(content)

    @staticmethod
    def _extract_json_text(raw_text: str) -> str:
        text = raw_text.strip()
        fenced_match = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", text, re.IGNORECASE)
        if fenced_match:
            text = fenced_match.group(1).strip()
        start = text.find("{")
        end = text.rfind("}")
        if start >= 0 and end >= start:
            return text[start : end + 1]
        return text

    @classmethod
    def _load_loose_json_object(cls, raw_text: str) -> dict[str, object] | None:
        candidates: list[str] = []
        json_text = cls._extract_json_text(raw_text)
        if json_text:
            candidates.append(json_text)

        stripped = raw_text.strip()
        if stripped and stripped not in candidates:
            candidates.append(stripped)

        start = stripped.find("{")
        if start >= 0:
            trailing = stripped[start:]
            if trailing and trailing not in candidates:
                candidates.append(trailing)

        for candidate in candidates:
            try:
                payload = json.loads(candidate)
            except json.JSONDecodeError:
                with suppress(Exception):
                    payload = parse_partial_json(candidate)
                    if isinstance(payload, dict):
                        return payload
                continue
            if isinstance(payload, dict):
                return payload
        return None

    @classmethod
    def _coerce_aggregated_analysis_text(cls, raw_text: str) -> str:
        payload = cls._load_loose_json_object(raw_text)
        if not isinstance(payload, dict):
            return raw_text

        opinion_spectrum = payload.setdefault("opinion_spectrum", {})
        if isinstance(opinion_spectrum, dict):
            opinion_spectrum.setdefault("consensus", [])
            opinion_spectrum.setdefault("controversy", [])
            opinion_spectrum.setdefault("blind_spots", [])
            opinion_spectrum.setdefault("weak_signals", [])

        audience_gaps = payload.setdefault("audience_gaps", {})
        if isinstance(audience_gaps, dict):
            audience_gaps.setdefault("covered_audiences", "")
            audience_gaps.setdefault("people_gaps", [])
            audience_gaps.setdefault("scenario_gaps", [])
            audience_gaps.setdefault("depth_gaps", [])

        reusable_material = payload.setdefault("reusable_material", {})
        if isinstance(reusable_material, dict):
            reusable_material.setdefault("golden_quotes", [])
            high_score_references = reusable_material.setdefault("high_score_references", [])
            if isinstance(high_score_references, list):
                for item in high_score_references:
                    if not isinstance(item, dict):
                        continue
                    item.setdefault("article_id", 0)
                    item.setdefault("title", "")
                    item.setdefault("score", 0)
                    item.setdefault("reference_value", "待补充参考价值")
                    item.setdefault("summary", "")

        timing_assessment = payload.setdefault("timing_assessment", {})
        if isinstance(timing_assessment, dict):
            timing_assessment.setdefault("time_distribution", "")
            timing_assessment.setdefault("underlying_trend", "")
            timing_assessment.setdefault("trend_stage", "")
            timing_assessment.setdefault("stage_evidence", "")
            timing_assessment.setdefault("time_sensitive_topics", [])
            timing_assessment.setdefault("evergreen_topics", [])

        payload.setdefault("theme_clusters", [])
        return json.dumps(payload, ensure_ascii=False, indent=2)

    def _repair_structured_json(
        self,
        *,
        json_schema: str,
        raw_output: str,
        validation_error: str,
    ) -> str:
        repaired_response = self.repair_chain.invoke(
            {
                "json_schema": json_schema,
                "raw_output": raw_output,
                "validation_error": validation_error,
            }
        )
        return self._message_to_text(repaired_response)

    @classmethod
    def _summarize_parser_error(cls, exc: Exception) -> str:
        message = str(exc)
        hints: list[str] = []
        for key in [
            "timing_assessment",
            "reference_value",
            "summary",
            "platform_distribution",
            "source_type_distribution",
        ]:
            if key in message:
                hints.append(key)
        if hints:
            return "缺失或非法字段：" + "、".join(dict.fromkeys(hints))
        condensed = cls._extract_json_text(message)
        condensed = re.sub(r"\s+", " ", condensed).strip()
        return condensed[:180] if condensed else type(exc).__name__
