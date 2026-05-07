"""任务路由 /api/jobs/*（同步触发）"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Path, Query

from src.api.deps import get_fetcher, get_transcriber
from src.api.schemas import JobResultOut
from src.collector.rss_fetcher import RssFetcher
from src.transcriber.transcriber import TranscriberService

router = APIRouter(prefix="/api/jobs", tags=["jobs"])


@router.post("/fetch-rss", response_model=JobResultOut)
def fetch_rss(fetcher: RssFetcher = Depends(get_fetcher)) -> JobResultOut:
    stats = fetcher.run_once()
    return JobResultOut(ok=True, stats=stats)


@router.post("/fetch-source/{source_id}", response_model=JobResultOut)
def fetch_source(
    source_id: int = Path(..., ge=1),
    fetcher: RssFetcher = Depends(get_fetcher),
) -> JobResultOut:
    stats = fetcher.fetch_source(source_id)
    return JobResultOut(ok=True, stats=stats)


@router.post("/fetch-transcripts", response_model=JobResultOut)
def fetch_transcripts(
    limit: int | None = Query(None, ge=1, le=500),
    svc: TranscriberService = Depends(get_transcriber),
) -> JobResultOut:
    """手动触发转写（YouTube 字幕 / Podcast 音频转写）"""
    stats = svc.run_once(limit=limit)
    return JobResultOut(ok=True, stats=stats)
