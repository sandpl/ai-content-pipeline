"""数据库引擎与会话管理"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from sqlalchemy import create_engine, event, inspect, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from src.storage.models import Base

_engine: Engine | None = None
_SessionLocal: sessionmaker[Session] | None = None


def get_engine(db_path: str) -> Engine:
    """获取（或初始化）全局 SQLite 引擎，启用 WAL 模式以改善并发"""
    global _engine, _SessionLocal
    if _engine is not None:
        return _engine

    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    url = f"sqlite:///{db_path}"
    _engine = create_engine(url, echo=False, future=True, connect_args={"check_same_thread": False})

    @event.listens_for(_engine, "connect")
    def _set_sqlite_pragma(dbapi_connection, _):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL;")
        cursor.execute("PRAGMA foreign_keys=ON;")
        cursor.close()

    _SessionLocal = sessionmaker(bind=_engine, autoflush=False, autocommit=False, future=True)
    return _engine


def init_db(db_path: str) -> None:
    """建表（幂等） + 轻量迁移（新字段）"""
    engine = get_engine(db_path)
    Base.metadata.create_all(engine)
    _migrate_articles_transcript_columns(engine)
    _migrate_rss_fetch_run_columns(engine)
    _migrate_curation_ai_columns(engine)


def _migrate_articles_transcript_columns(engine: Engine) -> None:
    """SQLite 不支持 ALTER COLUMN，但支持 ADD COLUMN。
    为历史 articles 表补齐 transcript_* 字段，避免升级时需要手工删库。
    """
    inspector = inspect(engine)
    if "articles" not in inspector.get_table_names():
        return
    existing_cols = {c["name"] for c in inspector.get_columns("articles")}
    needed: list[tuple[str, str]] = [
        ("transcript_path", "VARCHAR(1024)"),
        ("transcript_lang", "VARCHAR(16)"),
        ("transcript_is_auto", "BOOLEAN NOT NULL DEFAULT 0"),
        ("transcript_fetched_at", "DATETIME"),
        ("transcript_attempts", "INTEGER NOT NULL DEFAULT 0"),
        ("transcript_status", "VARCHAR(32) NOT NULL DEFAULT 'idle'"),
        ("transcript_error", "TEXT"),
        ("transcript_started_at", "DATETIME"),
        ("transcript_finished_at", "DATETIME"),
    ]
    with engine.begin() as conn:
        for col, ddl in needed:
            if col not in existing_cols:
                conn.execute(text(f"ALTER TABLE articles ADD COLUMN {col} {ddl}"))
        if "transcript_status" in existing_cols or any(col == "transcript_status" for col, _ in needed):
            conn.execute(
                text(
                    """
                    UPDATE articles
                    SET transcript_status = CASE
                        WHEN has_transcript = 1 THEN 'ready'
                        WHEN transcript_status IS NULL OR transcript_status = '' THEN 'idle'
                        ELSE transcript_status
                    END
                    """
                )
            )


def _migrate_curation_ai_columns(engine: Engine) -> None:
    """为历史聚合结果表补齐收藏/采用等状态字段。"""
    inspector = inspect(engine)
    table_names = set(inspector.get_table_names())

    if "curation_ai_runs" in table_names:
        existing_run_cols = {c["name"] for c in inspector.get_columns("curation_ai_runs")}
        needed_run_cols: list[tuple[str, str]] = [
            ("updated_at", "DATETIME"),
            ("coverage_check", "TEXT NOT NULL DEFAULT '{}'"),
        ]
        with engine.begin() as conn:
            for col, ddl in needed_run_cols:
                if col not in existing_run_cols:
                    conn.execute(text(f"ALTER TABLE curation_ai_runs ADD COLUMN {col} {ddl}"))
            if "updated_at" not in existing_run_cols:
                conn.execute(
                    text(
                        """
                        UPDATE curation_ai_runs
                        SET updated_at = created_at
                        WHERE updated_at IS NULL
                        """
                    )
                )
            if "coverage_check" not in existing_run_cols:
                conn.execute(
                    text(
                        """
                        UPDATE curation_ai_runs
                        SET coverage_check = '{}'
                        WHERE coverage_check IS NULL
                        """
                    )
                )

    if "curation_ai_topic_ideas" not in table_names:
        return

    existing_idea_cols = {c["name"] for c in inspector.get_columns("curation_ai_topic_ideas")}
    needed_idea_cols: list[tuple[str, str]] = [
        ("is_favorite", "BOOLEAN NOT NULL DEFAULT 0"),
        ("is_adopted", "BOOLEAN NOT NULL DEFAULT 0"),
        ("created_at", "DATETIME"),
        ("updated_at", "DATETIME"),
        ("payload", "TEXT NOT NULL DEFAULT '{}'"),
    ]
    with engine.begin() as conn:
        for col, ddl in needed_idea_cols:
            if col not in existing_idea_cols:
                conn.execute(text(f"ALTER TABLE curation_ai_topic_ideas ADD COLUMN {col} {ddl}"))
        if "created_at" not in existing_idea_cols:
            conn.execute(
                text(
                    """
                    UPDATE curation_ai_topic_ideas
                    SET created_at = CURRENT_TIMESTAMP
                    WHERE created_at IS NULL
                    """
                )
            )
        if "updated_at" not in existing_idea_cols:
            conn.execute(
                text(
                    """
                    UPDATE curation_ai_topic_ideas
                    SET updated_at = COALESCE(created_at, CURRENT_TIMESTAMP)
                    WHERE updated_at IS NULL
                    """
                )
            )
        if "payload" not in existing_idea_cols:
            conn.execute(
                text(
                    """
                    UPDATE curation_ai_topic_ideas
                    SET payload = '{}'
                    WHERE payload IS NULL
                    """
                )
            )


def _migrate_rss_fetch_run_columns(engine: Engine) -> None:
    """为历史 rss_fetch_runs 表补齐增量进度字段。"""
    inspector = inspect(engine)
    if "rss_fetch_runs" not in inspector.get_table_names():
        return

    existing_cols = {c["name"] for c in inspector.get_columns("rss_fetch_runs")}
    needed_cols: list[tuple[str, str]] = [
        ("processed_sources", "INTEGER NOT NULL DEFAULT 0"),
    ]
    with engine.begin() as conn:
        for col, ddl in needed_cols:
            if col not in existing_cols:
                conn.execute(text(f"ALTER TABLE rss_fetch_runs ADD COLUMN {col} {ddl}"))
        if "processed_sources" not in existing_cols:
            conn.execute(
                text(
                    """
                    UPDATE rss_fetch_runs
                    SET processed_sources = CASE
                        WHEN status = 'completed' THEN sources_total
                        ELSE 0
                    END
                    WHERE processed_sources IS NULL OR processed_sources = 0
                    """
                )
            )


@contextmanager
def get_session(db_path: str) -> Iterator[Session]:
    """获取数据库会话（上下文管理器，自动提交/回滚）"""
    if _SessionLocal is None:
        get_engine(db_path)
    assert _SessionLocal is not None

    session = _SessionLocal()
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()
