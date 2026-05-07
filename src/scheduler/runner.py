"""调度运行入口：基于 APScheduler 的阻塞调度器"""

from __future__ import annotations

import signal
import sys

from apscheduler.schedulers.blocking import BlockingScheduler
from apscheduler.triggers.interval import IntervalTrigger

from src.collector import RssFetcher
from src.config import Settings
from src.logging_utils import logger
from src.transcriber import TranscriberService


def run_scheduler(settings: Settings) -> None:
    """启动定时调度，阻塞运行直到收到退出信号"""
    fetcher = RssFetcher(settings)
    transcriber = TranscriberService(settings)
    scheduler = BlockingScheduler(timezone="Asia/Shanghai")

    def rss_then_transcripts():
        """采集 → 字幕提取 串联任务"""
        fetcher.run_once()
        if settings.youtube.enable:
            try:
                transcriber.run_once(limit=30)
            except Exception as e:
                logger.exception(f"字幕提取异常：{e}")

    interval = settings.collector.interval_minutes
    scheduler.add_job(
        rss_then_transcripts,
        trigger=IntervalTrigger(minutes=interval),
        id="rss_fetch_job",
        name=f"RSS 采集 + 字幕（每 {interval} 分钟）",
        next_run_time=None,
        max_instances=1,
        coalesce=True,
    )

    logger.info(f"调度已启动：每 {interval} 分钟执行一次 RSS 采集 + YouTube 字幕提取")
    logger.info("先执行一次即时采集 ...")
    try:
        rss_then_transcripts()
    except Exception as e:
        logger.exception(f"首次采集失败：{e}")

    def _graceful_exit(signum, _frame):
        logger.info(f"收到信号 {signum}，准备退出 ...")
        scheduler.shutdown(wait=False)
        sys.exit(0)

    signal.signal(signal.SIGINT, _graceful_exit)
    signal.signal(signal.SIGTERM, _graceful_exit)

    try:
        scheduler.start()
    except (KeyboardInterrupt, SystemExit):
        logger.info("调度器已停止")
