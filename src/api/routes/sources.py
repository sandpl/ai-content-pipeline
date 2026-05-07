"""订阅源路由 /api/sources/*"""

from __future__ import annotations

import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy.orm import Session

from src.api.deps import get_db_session, get_settings
from src.api.schemas import (
    FeedSourceCreate,
    FeedSourceOut,
    FeedSourceUpdate,
    GroupsOut,
    ImportOpmlResult,
    PageResponse,
)
from src.collector import import_opml
from src.config import Settings
from src.storage import dao

router = APIRouter(prefix="/api/sources", tags=["sources"])


@router.get("", response_model=PageResponse[FeedSourceOut])
def list_sources(
    group: str | None = None,
    active: bool | None = None,
    q: str | None = None,
    page: int = 1,
    page_size: int = 50,
    session: Session = Depends(get_db_session),
) -> PageResponse[FeedSourceOut]:
    items, total = dao.list_sources(session, group=group, active=active, q=q, page=page, page_size=page_size)
    return PageResponse(
        total=total,
        page=page,
        page_size=page_size,
        items=[FeedSourceOut.model_validate(r) for r in items],
    )


@router.get("/groups", response_model=GroupsOut)
def list_groups(session: Session = Depends(get_db_session)) -> GroupsOut:
    return GroupsOut(groups=dao.list_groups(session))


@router.post("", response_model=FeedSourceOut, status_code=201)
def create_source(
    payload: FeedSourceCreate,
    session: Session = Depends(get_db_session),
) -> FeedSourceOut:
    # 检查 URL 是否已存在
    src = dao.get_feed_source_by_url(session, payload.url)
    if src:
        raise HTTPException(status_code=409, detail="URL 已存在")
    src = dao.create_feed_source(
        session,
        name=payload.name,
        url=payload.url,
        group_name=payload.group_name,
        is_active=payload.is_active,
    )
    session.flush()
    session.refresh(src)
    return FeedSourceOut.model_validate(src)


@router.patch("/{source_id}", response_model=FeedSourceOut)
def update_source(
    source_id: int,
    payload: FeedSourceUpdate,
    session: Session = Depends(get_db_session),
) -> FeedSourceOut:
    src = dao.update_feed_source(
        session,
        source_id,
        name=payload.name,
        group_name=payload.group_name,
        is_active=payload.is_active,
    )
    if src is None:
        raise HTTPException(status_code=404, detail="订阅源不存在")
    session.flush()
    session.refresh(src)
    return FeedSourceOut.model_validate(src)


@router.post("/batch-delete", status_code=200)
def batch_delete_sources(
    ids: list[int],
    session: Session = Depends(get_db_session),
) -> dict:
    """批量删除订阅源"""
    deleted = 0
    for sid in ids:
        if dao.delete_feed_source(session, sid):
            deleted += 1
    return {"deleted": deleted, "total": len(ids)}


@router.delete("/{source_id}", status_code=204)
def delete_source(
    source_id: int,
    session: Session = Depends(get_db_session),
) -> None:
    ok = dao.delete_feed_source(session, source_id)
    if not ok:
        raise HTTPException(status_code=404, detail="订阅源不存在")
    return None


@router.post("/{source_id}/toggle", response_model=FeedSourceOut)
def toggle_source(
    source_id: int,
    session: Session = Depends(get_db_session),
) -> FeedSourceOut:
    src = dao.toggle_feed_source(session, source_id)
    if src is None:
        raise HTTPException(status_code=404, detail="订阅源不存在")
    session.flush()
    session.refresh(src)
    return FeedSourceOut.model_validate(src)


@router.post("/import-opml", response_model=ImportOpmlResult)
def import_opml_file(
    file: UploadFile = File(...),
    settings: Settings = Depends(get_settings),
) -> ImportOpmlResult:
    if not file.filename:
        raise HTTPException(status_code=400, detail="缺少上传文件")

    suffix = Path(file.filename).suffix or ".opml"
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            delete=False, suffix=suffix, prefix="opml_upload_"
        ) as tmp:
            content = file.file.read()
            tmp.write(content)
            tmp_path = Path(tmp.name)
        stats = import_opml(str(tmp_path), settings.storage.db_path)
        return ImportOpmlResult(**stats)
    finally:
        if tmp_path and tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
