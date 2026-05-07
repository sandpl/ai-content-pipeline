"""应用配置定义与加载"""

from __future__ import annotations

import os
from pathlib import Path

import yaml
from dotenv import load_dotenv
from pydantic import BaseModel, Field


class AccountConfig(BaseModel):
    name: str = "AI前沿观察"
    description: str = ""


class CollectorConfig(BaseModel):
    interval_minutes: int = 30
    max_articles_per_source: int = 20
    lookback_days: int = 7
    opml_path: str = "./ai-feeds.opml"
    request_timeout_seconds: int = 15
    max_retries: int = 3


class StorageConfig(BaseModel):
    db_path: str = "./data/pipeline.db"
    log_dir: str = "./data/logs"
    transcript_dir: str = "./data/transcripts"


class YoutubeConfig(BaseModel):
    enable: bool = True
    subtitle_languages: list[str] = ["en", "en-US", "en-GB", "zh-Hans", "zh-CN", "zh"]
    allow_auto_captions: bool = True
    yt_dlp_path: str = "yt-dlp"
    download_timeout_seconds: int = 120
    max_concurrent: int = 2
    # 反爬应对：从本地浏览器读取 cookies，常见值：chrome / safari / firefox / edge
    cookies_from_browser: str | None = None
    # 也支持指定 Netscape 格式 cookies 文件（优先级高于 cookies_from_browser）
    cookies_file: str | None = None
    # 失败后回退到 youtube-transcript-api（P1 再接）
    enable_fallback_api: bool = False


class GroqWhisperConfig(BaseModel):
    enable: bool = False
    api_key: str = ""
    base_url: str = "https://api.groq.com/openai/v1"
    model: str = "whisper-large-v3-turbo"
    language: str | None = None
    request_timeout_seconds: int = 600
    ffmpeg_path: str = "ffmpeg"
    max_upload_size_mb: int = 20
    chunk_seconds: int = 3000
    target_sample_rate: int = 16000
    target_audio_bitrate_kbps: int = 32


class VolcengineAsrConfig(BaseModel):
    enable: bool = False
    app_key: str = ""
    access_key: str = ""
    secret_key: str = ""
    submit_endpoint: str = "https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit"
    query_endpoint: str = "https://openspeech.bytedance.com/api/v3/auc/bigmodel/query"
    resource_id: str = "volc.seedasr.auc"
    model_name: str = "bigmodel"
    uid: str = "rss-pipeline"
    language: str | None = None
    request_timeout_seconds: int = 60
    query_interval_seconds: float = 1.0
    query_timeout_seconds: int = 300


class LoggingConfig(BaseModel):
    level: str = "INFO"
    rotation: str = "10 MB"
    retention: str = "14 days"


class LlmConfig(BaseModel):
    provider: str = "deepseek"
    model: str = "deepseek-chat"
    api_key: str = ""
    base_url: str = "https://api.deepseek.com"
    temperature: float = 0.3
    request_timeout_seconds: int = 1800
    translate_prompt_template: str = (
        "你是一个专业翻译。请将以下文本翻译成{target_lang}，"
        "保持原文格式和语气，只返回翻译结果，不要加任何解释。\n{text}"
    )
    evaluate_prompt_template: str = ""


class CurationConfig(BaseModel):
    """AI 聚合分析配置"""

    batch_size: int = 50
    batch_threshold: int = 80
    request_timeout_seconds: int = 3600


class WriterAgentConfig(BaseModel):
    """Writer 专用 AI Agent 配置"""

    id: str
    type: str = "api"  # "api" (LangChain) 或 "cli" (spawn 子进程)
    # --- API 模式字段 ---
    provider: str = ""  # deepseek / qwen / openai
    model: str = ""
    label: str = ""
    description: str = ""
    base_url: str | None = None
    api_key: str | None = None  # 如果为空，回退到对应 provider 的环境变量
    temperature: float = 0.7
    # --- CLI 模式字段 ---
    bin: str = ""  # CLI 可执行文件名，如 "claude" / "codex"
    stream_format: str = "plain"  # plain / claude-stream-json / json-event-stream
    timeout_seconds: int = 1800


class WriterConfig(BaseModel):
    """内容写作配置 — 独立于全局 LLM"""

    default_agent: str = "deepseek"
    agents: list[WriterAgentConfig] = Field(default_factory=list)


class Settings(BaseModel):
    """应用总配置。后续阶段可在此追加 evaluation/push/cover 等配置"""

    account: AccountConfig = Field(default_factory=AccountConfig)
    collector: CollectorConfig = Field(default_factory=CollectorConfig)
    storage: StorageConfig = Field(default_factory=StorageConfig)
    youtube: YoutubeConfig = Field(default_factory=YoutubeConfig)
    groq_whisper: GroqWhisperConfig = Field(default_factory=GroqWhisperConfig)
    volcengine_asr: VolcengineAsrConfig = Field(default_factory=VolcengineAsrConfig)
    logging: LoggingConfig = Field(default_factory=LoggingConfig)
    llm: LlmConfig = Field(default_factory=LlmConfig)
    curation: CurationConfig = Field(default_factory=CurationConfig)
    writer: WriterConfig = Field(default_factory=WriterConfig)

    def ensure_dirs(self) -> None:
        """确保运行时目录存在"""
        Path(self.storage.db_path).parent.mkdir(parents=True, exist_ok=True)
        Path(self.storage.log_dir).mkdir(parents=True, exist_ok=True)
        Path(self.storage.transcript_dir).mkdir(parents=True, exist_ok=True)


def _expand_env_vars(value):
    """递归展开字符串中的 ${VAR} 环境变量占位符"""
    if isinstance(value, str):
        return os.path.expandvars(value)
    if isinstance(value, dict):
        return {k: _expand_env_vars(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_expand_env_vars(v) for v in value]
    return value


def load_settings(config_path: str | None = None) -> Settings:
    """加载配置：.env → YAML → Settings"""
    project_root = Path(__file__).resolve().parents[2]
    env_path = project_root / ".env"
    if env_path.exists():
        load_dotenv(env_path)

    cfg_file = Path(config_path) if config_path else project_root / "config.yaml"
    if not cfg_file.exists():
        raise FileNotFoundError(f"找不到配置文件：{cfg_file}")

    with cfg_file.open("r", encoding="utf-8") as f:
        raw = yaml.safe_load(f) or {}

    raw = _expand_env_vars(raw)
    settings = Settings(**raw)
    settings.ensure_dirs()
    return settings
