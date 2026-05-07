"""内容写作路由 /api/writer/*"""

from __future__ import annotations

from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends
from starlette.responses import StreamingResponse

from src.api.deps import get_settings
from src.api.schemas import (
    WriterAgentOut,
    WriterSkillOut,
    WriterStreamRequest,
)
from src.config import Settings
from src.writer.agent_manager import get_available_agents_async
from src.writer.interaction_log import append_writer_log
from src.writer.models import TopicContext
from src.writer.skill_loader import load_skills
from src.writer.stream_executor import stream_cli_agent

router = APIRouter(prefix="/api/writer", tags=["writer"])

_PROJECT_ROOT = Path(__file__).resolve().parents[3]
_SKILLS_DIR = _PROJECT_ROOT / "writer-skills"


@router.get("/agents", response_model=list[WriterAgentOut])
async def list_agents(
    settings: Settings = Depends(get_settings),
) -> list[WriterAgentOut]:
    """返回可用的 AI Agent 列表（异步并行探测，带缓存）"""
    agents = await get_available_agents_async(settings)
    return [
        WriterAgentOut(
            id=a.id,
            type=a.type,
            label=a.label,
            description=a.description,
            provider=a.provider,
            model=a.model,
            available=a.available,
            version=a.version,
            model_options=a.model_options or [],
            reasoning_options=a.reasoning_options or [],
        )
        for a in agents
    ]


@router.post("/agents/rescan", response_model=list[WriterAgentOut])
async def rescan_agents(
    settings: Settings = Depends(get_settings),
) -> list[WriterAgentOut]:
    """重新扫描本地 CLI Agent（对齐 OD 前端的 Rescan 按钮）

    忽略缓存，重新执行 PATH 解析 + --version + --help 能力探测。
    适合在安装/更新 CLI 工具后调用。
    """
    agents = await get_available_agents_async(settings, force_rescan=True)
    return [
        WriterAgentOut(
            id=a.id,
            type=a.type,
            label=a.label,
            description=a.description,
            provider=a.provider,
            model=a.model,
            available=a.available,
            version=a.version,
            model_options=a.model_options or [],
            reasoning_options=a.reasoning_options or [],
        )
        for a in agents
    ]


@router.get("/skills", response_model=list[WriterSkillOut])
def list_skills() -> list[WriterSkillOut]:
    """返回可用的 Writer Skill 列表"""
    skills = load_skills(_SKILLS_DIR)
    return [
        WriterSkillOut(
            id=s.id,
            name=s.name,
            description=s.description,
            triggers=s.triggers,
            mode=s.mode,
            platform=s.platform,
            scenario=s.scenario,
            tone=s.tone,
            structure=s.structure,
            evidence_policy=s.evidence_policy,
            title_strategy=s.title_strategy,
            cta_style=s.cta_style,
            anti_patterns=s.anti_patterns,
        )
        for s in skills
    ]


@router.post("/stream")
async def stream_generate(
    req: WriterStreamRequest,
    settings: Settings = Depends(get_settings),
) -> StreamingResponse:
    """SSE 流式生成内容 — 通过 CLI Agent 逐行输出"""
    # 将请求中的 topics 转换为 TopicContext 列表
    topic_contexts = [
        TopicContext(
            title=t.title,
            core_message=t.core_message,
            source_type=t.source_type,
            source_detail=t.source_detail,
            content_skeleton_opening=t.content_skeleton_opening,
            content_skeleton_body=t.content_skeleton_body,
            content_skeleton_climax=t.content_skeleton_climax,
            content_skeleton_closing=t.content_skeleton_closing,
            differentiator=t.differentiator,
            engagement_hook=t.engagement_hook,
            writing_style=t.writing_style,
            target_audience=t.target_audience,
            platform_reason=t.platform_reason,
            desired_reader_reaction=t.desired_reader_reaction,
            title_options=t.title_options,
            related_themes=t.related_themes,
            related_articles=t.related_articles,
            related_article_contents=t.related_article_contents,
            related_viewpoints=t.related_viewpoints,
            source_evidence=t.source_evidence,
            related_quotes=t.related_quotes,
        )
        for t in req.topics
    ]

    trace_id = uuid4().hex[:12]
    append_writer_log(
        settings,
        event="writer.stream.request",
        trace_id=trace_id,
        payload={
            "mode": req.mode,
            "count": req.count,
            "agent_id": req.agent_id,
            "model": req.model,
            "reasoning": req.reasoning,
            "skill_id": req.skill_id,
            "response_mode": req.response_mode,
            "user_message": req.user_message or "",
            "latest_text": req.latest_text or "",
            "latest_result": req.latest_result,
            "conversation": [item.model_dump() for item in req.conversation],
            "topics": [topic.__dict__ for topic in topic_contexts],
        },
    )

    event_generator = stream_cli_agent(
        settings=settings,
        mode=req.mode,
        topics=topic_contexts,
        count=req.count,
        agent_id=req.agent_id,
        model=req.model,
        reasoning=req.reasoning,
        skill_id=req.skill_id,
        conversation=[item.model_dump() for item in req.conversation],
        user_message=req.user_message,
        latest_result=req.latest_result,
        latest_text=req.latest_text,
        response_mode=req.response_mode,
        trace_id=trace_id,
    )

    return StreamingResponse(
        event_generator,
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
