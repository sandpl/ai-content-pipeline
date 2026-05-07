import json
from datetime import datetime

from langchain_core.output_parsers import PydanticOutputParser

from src.api.schemas import (
    CurationAggregatedAnalysisOut,
    CurationAudienceGapsOut,
    CurationConsensusPointOut,
    CurationContentBodyBlockOut,
    CurationContentSkeletonOut,
    CurationCoverageCheckOut,
    CurationOpinionSpectrumOut,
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
from src.llm.curation_generator import CurationGenerator, CurationTopicIdeasOut
from src.storage.models import Article, ArticleAnalysis, FeedSource


class FakeChain:
    def __init__(self, callback):
        self.callback = callback
        self.calls = []

    def invoke(self, payload):
        self.calls.append(payload)
        return self.callback(payload)


class FakeMessage:
    def __init__(self, content: str):
        self.content = content


def make_article(article_id: int) -> Article:
    source = FeedSource(
        id=article_id,
        name=f"Source {article_id}",
        url=f"https://source-{article_id}.example.com",
        group_name="AI",
        is_active=True,
        created_at=datetime(2026, 1, 1),
    )
    analysis = ArticleAnalysis(
        article_id=article_id,
        one_sentence_summary=f"Summary {article_id}",
        summary_zh=f"中文摘要 {article_id}",
        main_points=json.dumps(
            [{"point": f"Point {article_id}", "explanation": f"Explain {article_id}"}],
            ensure_ascii=False,
        ),
        key_quotes=json.dumps([f"Quote {article_id}"], ensure_ascii=False),
        domain="AI",
        tags=json.dumps([f"tag-{article_id % 3}"], ensure_ascii=False),
        overall_score=8.0,
    )
    article = Article(
        id=article_id,
        source_id=source.id,
        title=f"Article {article_id}",
        url=f"https://article-{article_id}.example.com",
        published_at=datetime(2026, 1, 1),
        fetched_at=datetime(2026, 1, 1),
        has_transcript=False,
        transcript_is_auto=False,
        transcript_status="idle",
    )
    article.source = source
    article.article_analysis = analysis
    analysis.article = article
    return article


def make_analysis(article_ids: list[int]) -> CurationAggregatedAnalysisOut:
    selected_articles = [
        CurationSelectedArticleOut(
            id=article_id,
            title=f"Article {article_id}",
            source_name=f"Source {article_id}",
            overall_score=8.0,
        )
        for article_id in article_ids
    ]
    return CurationAggregatedAnalysisOut(
        theme_clusters=[
            CurationThemeClusterOut(
                name="Cluster",
                description="Cluster description",
                article_count=len(selected_articles),
                articles=selected_articles,
                core_viewpoints=["Shared viewpoint"],
                internal_differences=["Different angle"],
                top_quotes=[],
            )
        ],
        opinion_spectrum=CurationOpinionSpectrumOut(
            consensus=[
                CurationConsensusPointOut(
                    viewpoint="Consensus",
                    supporting_count=len(article_ids),
                    supporting_article_ids=article_ids,
                )
            ],
            controversy=[],
            blind_spots=["Blind spot"],
            weak_signals=[
                CurationWeakSignalOut(
                    signal="Weak signal",
                    source_article_ids=article_ids[:1],
                    why_notable="Worth watching",
                )
            ],
        ),
        audience_gaps=CurationAudienceGapsOut(
            covered_audiences="Builders",
            people_gaps=["Operators"],
            scenario_gaps=["Team sync"],
            depth_gaps=[],
        ),
        reusable_material=CurationReusableMaterialOut(
            golden_quotes=[],
            high_score_references=[],
        ),
        timing_assessment=CurationTimingAssessmentOut(
            time_distribution="集中",
            underlying_trend="AI adoption",
            trend_stage="上升",
            stage_evidence="More articles this week",
            time_sensitive_topics=[
                CurationTimeSensitiveTopicOut(
                    topic="Ship faster",
                    urgency="高",
                    reason="Window is open",
                )
            ],
            evergreen_topics=["Workflow"],
        ),
    )


def make_topic_result(article_ids: list[int]) -> CurationTopicIdeasOut:
    return CurationTopicIdeasOut(
        topics=[
            CurationTopicIdeaOut(
                title="Batch-safe topic",
                core_message="Explain the opportunity",
                source_type="blind_spot",
                source_detail="From merged analysis",
                related_article_ids=article_ids[:3],
                title_options=[
                    CurationTopicTitleOptionOut(
                        title="Title A",
                        style="信息差型",
                        why="Show an insight gap",
                    ),
                    CurationTopicTitleOptionOut(
                        title="Title B",
                        style="争议反常识型",
                        why="Create tension",
                    ),
                    CurationTopicTitleOptionOut(
                        title="Title C",
                        style="实用清单型",
                        why="Promise execution value",
                    ),
                ],
                target_platform="公众号",
                platform_reason="Best for long-form explanation",
                short_video_friendly=False,
                suggested_writing_approach=CurationWritingApproachOut(
                    style="分析型",
                    reason="Need structured reasoning",
                    target_audience="AI practitioners",
                    desired_reader_reaction="Want to try it",
                ),
                content_skeleton=CurationContentSkeletonOut(
                    opening="先别急着把所有文章一次性丢给模型。",
                    body=[
                        CurationContentBodyBlockOut(
                            point="Split into batches",
                            method="Explain hierarchical aggregation",
                            source_ref="Article 1 / Article 2",
                        )
                    ],
                    climax="The merge step turns batches into one map.",
                    closing="Use batching before increasing brute-force timeout.",
                ),
                differentiator="More reliable for large sets",
                engagement_hook="How many articles do you batch today?",
                difficulty=2,
                priority="高",
                priority_reason="Large runs fail without it",
            )
        ],
        coverage_check=CurationCoverageCheckOut(
            source_type_distribution={"blind_spot": 1},
            platform_distribution={"公众号": 1},
            short_video_count=0,
            style_diversity_check="Enough variety for this test",
        ),
    )


def build_generator(
    *,
    batch_size: int,
    batch_threshold: int,
    stage1_callback,
    stage1_merge_callback,
):
    generator = CurationGenerator.__new__(CurationGenerator)
    generator.batch_size = batch_size
    generator.batch_threshold = batch_threshold
    generator.stage1_parser = PydanticOutputParser(
        pydantic_object=CurationAggregatedAnalysisOut
    )
    generator.stage1_model_chain = FakeChain(
        lambda payload: FakeMessage(
            stage1_callback(payload).model_dump_json(ensure_ascii=False, indent=2)
        )
    )
    generator.stage1_merge_parser = PydanticOutputParser(
        pydantic_object=CurationAggregatedAnalysisOut
    )
    generator.stage1_merge_model_chain = FakeChain(
        lambda payload: FakeMessage(
            stage1_merge_callback(payload).model_dump_json(ensure_ascii=False, indent=2)
        )
    )
    generator.repair_chain = FakeChain(lambda payload: FakeMessage(payload["raw_output"]))
    generator.stage2_chain = FakeChain(lambda payload: make_topic_result([1, 2, 3]))
    return generator


def test_generate_uses_batched_stage1_for_large_article_sets():
    articles = [make_article(index) for index in range(1, 121)]

    def stage1_callback(payload):
        article_count = payload["article_count"]
        return make_analysis(list(range(1, article_count + 1)))

    merge_payloads = []

    def stage1_merge_callback(payload):
        merge_payloads.append(payload)
        return make_analysis([1, 2, 3, 4, 5])

    generator = build_generator(
        batch_size=50,
        batch_threshold=80,
        stage1_callback=stage1_callback,
        stage1_merge_callback=stage1_merge_callback,
    )

    result = generator.generate(articles)

    assert len(generator.stage1_model_chain.calls) == 3
    assert [call["article_count"] for call in generator.stage1_model_chain.calls] == [50, 50, 20]
    assert len(generator.stage1_merge_model_chain.calls) == 1
    assert merge_payloads[0]["batch_count"] == 3
    assert result.aggregated_analysis.theme_clusters[0].article_count == 5
    assert result.topic_ideas[0].title == "Batch-safe topic"


def test_generate_skips_merge_for_small_article_sets():
    articles = [make_article(index) for index in range(1, 21)]

    generator = build_generator(
        batch_size=50,
        batch_threshold=80,
        stage1_callback=lambda payload: make_analysis([1, 2, 3]),
        stage1_merge_callback=lambda payload: make_analysis([1, 2, 3]),
    )

    result = generator.generate(articles)

    assert len(generator.stage1_model_chain.calls) == 1
    assert len(generator.stage1_merge_model_chain.calls) == 0
    assert result.aggregated_analysis.theme_clusters[0].article_count == 3


def test_coerce_aggregated_analysis_text_fills_missing_required_fields():
    raw_text = json.dumps(
        {
            "theme_clusters": [],
            "opinion_spectrum": {},
            "audience_gaps": {},
            "reusable_material": {
                "golden_quotes": [],
                "high_score_references": [
                    {
                        "article_id": 12,
                        "title": "Reference",
                        "score": 9.1,
                        "summary": "Useful summary",
                    }
                ],
            },
        },
        ensure_ascii=False,
    )

    repaired = CurationGenerator._coerce_aggregated_analysis_text(raw_text)
    parsed = CurationAggregatedAnalysisOut.model_validate_json(repaired)

    assert parsed.timing_assessment.trend_stage == ""
    assert parsed.reusable_material.high_score_references[0].reference_value == "待补充参考价值"
    assert parsed.reusable_material.high_score_references[0].summary == "Useful summary"


def test_coerce_aggregated_analysis_text_backfills_missing_reference_summary():
    raw_text = json.dumps(
        {
            "theme_clusters": [],
            "opinion_spectrum": {},
            "audience_gaps": {},
            "reusable_material": {
                "golden_quotes": [],
                "high_score_references": [
                    {
                        "article_id": 12,
                        "title": "Reference",
                        "score": 9.1,
                        "reference_value": "Why it matters",
                    }
                ],
            },
        },
        ensure_ascii=False,
    )

    repaired = CurationGenerator._coerce_aggregated_analysis_text(raw_text)
    parsed = CurationAggregatedAnalysisOut.model_validate_json(repaired)

    assert parsed.reusable_material.high_score_references[0].summary == ""
    assert parsed.reusable_material.high_score_references[0].reference_value == "Why it matters"


def test_invoke_stage1_merge_uses_local_coercion_when_repair_output_is_still_incomplete():
    generator = CurationGenerator.__new__(CurationGenerator)
    generator.stage1_parser = PydanticOutputParser(
        pydantic_object=CurationAggregatedAnalysisOut
    )
    generator.stage1_merge_parser = PydanticOutputParser(
        pydantic_object=CurationAggregatedAnalysisOut
    )
    invalid_merge_output = json.dumps(
        {
            "theme_clusters": [],
            "opinion_spectrum": {},
            "audience_gaps": {},
            "reusable_material": {
                "golden_quotes": [],
                "high_score_references": [
                    {
                        "article_id": 7,
                        "title": "Ref",
                        "score": 8.8,
                        "summary": "Summary",
                    }
                ],
            },
        },
        ensure_ascii=False,
    )
    generator.stage1_merge_model_chain = FakeChain(
        lambda payload: FakeMessage(invalid_merge_output)
    )
    generator.repair_chain = FakeChain(
        lambda payload: FakeMessage(payload["raw_output"])
    )

    result = generator._invoke_stage1_merge(
        {
            "json_schema": "{}",
        },
        trace_id="test-trace",
    )

    assert result.timing_assessment.time_distribution == ""
    assert result.reusable_material.high_score_references[0].reference_value == "待补充参考价值"
    assert len(generator.repair_chain.calls) == 1


def test_invoke_stage1_uses_repair_for_incomplete_batch_output():
    generator = CurationGenerator.__new__(CurationGenerator)
    generator.stage1_parser = PydanticOutputParser(
        pydantic_object=CurationAggregatedAnalysisOut
    )
    broken_stage1_output = json.dumps(
        {
            "theme_clusters": [],
            "opinion_spectrum": {},
            "audience_gaps": {},
            "reusable_material": {
                "golden_quotes": [],
                "high_score_references": [
                    {
                        "article_id": 31,
                        "title": "Batch Ref",
                        "score": 8.4,
                        "summary": "Batch summary",
                    }
                ],
            },
        },
        ensure_ascii=False,
    )
    generator.stage1_model_chain = FakeChain(
        lambda payload: FakeMessage(broken_stage1_output)
    )
    generator.repair_chain = FakeChain(
        lambda payload: FakeMessage(payload["raw_output"])
    )

    result = generator._invoke_stage1(
        [make_article(1), make_article(2)],
        batch_index=4,
        batch_count=5,
        trace_id="stage1-trace",
    )

    assert result.timing_assessment.time_distribution == ""
    assert result.reusable_material.high_score_references[0].reference_value == "待补充参考价值"
    assert len(generator.repair_chain.calls) == 1


def test_coerce_aggregated_analysis_text_handles_partial_json_from_repair():
    partial_text = """
修复后的 JSON 如下：
{
  "theme_clusters": [],
  "opinion_spectrum": {},
  "audience_gaps": {},
  "reusable_material": {
    "golden_quotes": [],
    "high_score_references": [
      {
        "article_id": 12,
        "title": "Reference",
        "score": 9.1,
        "reference_value": "Why it matters"
      }
    ]
  }
""".strip()

    repaired = CurationGenerator._coerce_aggregated_analysis_text(partial_text)
    parsed = CurationAggregatedAnalysisOut.model_validate_json(repaired)

    assert parsed.timing_assessment.time_distribution == ""
    assert parsed.reusable_material.high_score_references[0].summary == ""
    assert parsed.reusable_material.high_score_references[0].reference_value == "Why it matters"
