"""FastAPI 应用工厂"""

from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from src.config import Settings
from src.logging_utils import logger
from src.storage.database import init_db


def create_app(settings: Settings) -> FastAPI:
    """构造 FastAPI 实例并注册路由"""

    app = FastAPI(
        title="AI Content Pipeline API",
        description="为 RSS 采集 + YouTube 字幕管线提供本机管理接口",
        version="0.1.0",
        docs_url="/api/docs",
        redoc_url="/api/redoc",
        openapi_url="/api/openapi.json",
    )
    app.state.settings = settings

    # CORS：开发环境允许本机前端
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:5173",
            "http://127.0.0.1:5173",
        ],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # 启动时确保数据库就绪
    @app.on_event("startup")
    def _startup() -> None:
        init_db(settings.storage.db_path)
        logger.info(f"API 服务启动，DB={settings.storage.db_path}")

    # 全局异常：统一 JSON 结构
    @app.exception_handler(Exception)
    async def _unhandled_exc(_request: Request, exc: Exception) -> JSONResponse:
        logger.exception(f"未捕获异常：{exc}")
        return JSONResponse(
            status_code=500,
            content={"code": "internal_error", "message": str(exc)},
        )

    # 健康检查
    @app.get("/api/health", tags=["meta"])
    def health() -> dict:
        return {"status": "ok"}

    # 注册业务路由
    from src.api.routes import articles, jobs, sources, stats, writer

    app.include_router(sources.router)
    app.include_router(articles.router)
    app.include_router(jobs.router)
    app.include_router(stats.router)
    app.include_router(writer.router)

    return app
