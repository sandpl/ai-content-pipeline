"""OPML 文件导入：批量写入 feed_sources"""

from __future__ import annotations

from pathlib import Path

import listparser

from src.logging_utils import logger
from src.storage.dao import upsert_feed_source
from src.storage.database import get_session


def import_opml(opml_path: str, db_path: str) -> dict:
    """解析 OPML 并写入订阅源表

    Returns:
        统计信息 dict: {"total": N, "inserted": X, "updated": Y}
    """
    path = Path(opml_path)
    if not path.exists():
        raise FileNotFoundError(f"OPML 文件不存在：{opml_path}")

    logger.info(f"开始解析 OPML 文件: {opml_path}")
    result = listparser.parse(path.read_text(encoding="utf-8"))

    if not result.feeds:
        logger.warning("OPML 文件中未找到任何订阅源")
        return {"total": 0, "inserted": 0, "updated": 0}

    total = len(result.feeds)
    inserted = 0
    with get_session(db_path) as session:
        for feed in result.feeds:
            url = (feed.get("url") or "").strip()
            title = (feed.get("title") or url).strip()
            if not url:
                continue
            tags = feed.get("tags") or []
            group_name = tags[0] if tags else None

            _, is_new = upsert_feed_source(session, name=title, url=url, group_name=group_name)
            if is_new:
                inserted += 1

    updated = total - inserted
    logger.info(f"OPML 导入完成: 总计 {total}, 新增 {inserted}, 已存在 {updated}")
    return {"total": total, "inserted": inserted, "updated": updated}
