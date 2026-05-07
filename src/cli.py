"""命令行入口：基于 Click"""

from __future__ import annotations

import click
from sqlalchemy import func, select

from src.collector import RssFetcher, import_opml
from src.config import load_settings
from src.logging_utils import logger, setup_logger
from src.scheduler import run_scheduler
from src.storage import Article, FeedSource, init_db
from src.storage.database import get_session
from src.transcriber import TranscriberService


def _bootstrap(config_path: str | None = None):
    settings = load_settings(config_path)
    setup_logger(
        log_dir=settings.storage.log_dir,
        level=settings.logging.level,
        rotation=settings.logging.rotation,
        retention=settings.logging.retention,
    )
    return settings


@click.group()
@click.option("-c", "--config", default=None, help="配置文件路径，默认 ./config.yaml")
@click.pass_context
def cli(ctx: click.Context, config: str | None) -> None:
    """AI Content Pipeline - RSS 采集管理工具"""
    ctx.ensure_object(dict)
    ctx.obj["settings"] = _bootstrap(config)


@cli.command("init-db")
@click.pass_context
def init_db_cmd(ctx: click.Context) -> None:
    """初始化 SQLite 数据库（建表）"""
    settings = ctx.obj["settings"]
    init_db(settings.storage.db_path)
    logger.info(f"数据库已初始化：{settings.storage.db_path}")


@cli.command("import-opml")
@click.argument("opml_path", type=click.Path(exists=True, dir_okay=False))
@click.pass_context
def import_opml_cmd(ctx: click.Context, opml_path: str) -> None:
    """从 OPML 文件导入订阅源"""
    settings = ctx.obj["settings"]
    init_db(settings.storage.db_path)
    stats = import_opml(opml_path, settings.storage.db_path)
    click.echo(f"导入完成: {stats}")


@cli.command("list-sources")
@click.pass_context
def list_sources_cmd(ctx: click.Context) -> None:
    """列出所有订阅源"""
    settings = ctx.obj["settings"]
    init_db(settings.storage.db_path)
    with get_session(settings.storage.db_path) as session:
        sources = list(session.execute(select(FeedSource)).scalars())
        if not sources:
            click.echo("(暂无订阅源)")
            return
        for s in sources:
            marker = "✓" if s.is_active else "✗"
            click.echo(f"  [{marker}] #{s.id:<4} {s.name:<30} | {s.group_name or '-':<15} | {s.url}")
        click.echo(f"\n共 {len(sources)} 个订阅源")


@cli.command("fetch-once")
@click.pass_context
def fetch_once_cmd(ctx: click.Context) -> None:
    """手动触发一次采集"""
    settings = ctx.obj["settings"]
    init_db(settings.storage.db_path)
    fetcher = RssFetcher(settings)
    stats = fetcher.run_once()
    click.echo(f"采集完成: {stats}")


@cli.command("fetch-transcripts")
@click.option("--limit", type=int, default=None, help="最多处理多少篇（默认全部待处理）")
@click.pass_context
def fetch_transcripts_cmd(ctx: click.Context, limit: int | None) -> None:
    """手动触发转写（YouTube 字幕 / Podcast Whisper）"""
    settings = ctx.obj["settings"]
    init_db(settings.storage.db_path)
    transcriber = TranscriberService(settings)
    stats = transcriber.run_once(limit=limit)
    click.echo(f"转写完成: {stats}")


@cli.command("stats")
@click.pass_context
def stats_cmd(ctx: click.Context) -> None:
    """查看采集统计"""
    settings = ctx.obj["settings"]
    init_db(settings.storage.db_path)
    with get_session(settings.storage.db_path) as session:
        src_total = session.execute(select(func.count(FeedSource.id))).scalar_one()
        src_active = session.execute(
            select(func.count(FeedSource.id)).where(FeedSource.is_active.is_(True))
        ).scalar_one()
        art_total = session.execute(select(func.count(Article.id))).scalar_one()
        transcript_count = session.execute(
            select(func.count(Article.id)).where(Article.has_transcript.is_(True))
        ).scalar_one()
        click.echo(f"订阅源：{src_active} 活跃 / {src_total} 总计")
        click.echo(f"文章总数：{art_total}")
        click.echo(f"已提取字幕：{transcript_count} 篇")


@cli.command("run")
@click.pass_context
def run_cmd(ctx: click.Context) -> None:
    """启动定时调度（阻塞运行）"""
    settings = ctx.obj["settings"]
    init_db(settings.storage.db_path)
    run_scheduler(settings)


@cli.command("serve")
@click.option("--host", default="127.0.0.1", help="监听地址")
@click.option("--port", default=8000, type=int, help="监听端口")
@click.option("--reload", is_flag=True, help="开发模式热重载（仅限调试）")
@click.pass_context
def serve_cmd(ctx: click.Context, host: str, port: int, reload: bool) -> None:
    """启动 HTTP API 服务（供前端管理界面调用）"""
    import uvicorn

    from src.api.app import create_app

    settings = ctx.obj["settings"]
    init_db(settings.storage.db_path)
    logger.info(f"启动 HTTP API 服务：http://{host}:{port}")

    if reload:
        # reload 模式下 uvicorn 需要 import string；此处直接关闭 reload 以简化
        logger.warning("--reload 在当前入口下不可用，已忽略。请使用 `uvicorn src.api.app:create_app --factory --reload`")
    uvicorn.run(create_app(settings), host=host, port=port, log_level=settings.logging.level.lower())


if __name__ == "__main__":
    cli(obj={})
