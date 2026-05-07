"""时间工具函数"""

from datetime import UTC, datetime, timedelta, timezone

# 北京时间 UTC+8
CST = timezone(timedelta(hours=8))


def now_cst() -> datetime:
    """返回当前北京时间（naive datetime，无时区信息）"""
    return datetime.now(CST).replace(tzinfo=None)


def utc_to_cst(dt: datetime) -> datetime:
    """将 UTC 时间转为北京时间（naive datetime）"""
    if dt.tzinfo is None:
        # 假设是 UTC
        dt = dt.replace(tzinfo=UTC)
    return dt.astimezone(CST).replace(tzinfo=None)
