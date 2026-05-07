"""FastAPI 依赖注入"""

from __future__ import annotations

from collections.abc import Iterator

from fastapi import Request
from sqlalchemy.orm import Session

from src.collector.rss_fetcher import RssFetcher
from src.config import Settings
from src.storage.database import get_session
from src.transcriber.transcriber import TranscriberService


def get_settings(request: Request) -> Settings:
    """从 app.state 读取启动时注入的 Settings 实例"""
    return request.app.state.settings


def get_db_session(request: Request) -> Iterator[Session]:
    """每个请求一个数据库会话"""
    settings: Settings = request.app.state.settings
    with get_session(settings.storage.db_path) as session:
        yield session


def get_fetcher(request: Request) -> RssFetcher:
    """惰性构造 RssFetcher 单例，挂在 app.state 上复用"""
    state = request.app.state
    fetcher = getattr(state, "_fetcher", None)
    if fetcher is None:
        fetcher = RssFetcher(state.settings)
        state._fetcher = fetcher
    return fetcher


def get_transcriber(request: Request) -> TranscriberService:
    """惰性构造 TranscriberService 单例"""
    state = request.app.state
    svc = getattr(state, "_transcriber", None)
    if svc is None:
        svc = TranscriberService(state.settings)
        state._transcriber = svc
    return svc
