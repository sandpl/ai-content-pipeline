from __future__ import annotations

import json
import time
import uuid
from dataclasses import dataclass
from urllib.parse import urlparse

import requests

from src.logging_utils import logger

_PENDING_STATUSES = {"pending", "processing", "running", "queued"}
_SUCCESS_STATUSES = {"success", "succeeded", "done", "completed", "finished"}
_FAILED_STATUSES = {"failed", "fail", "error", "timeout", "canceled", "cancelled"}


class VolcengineAsrError(RuntimeError):
    pass


@dataclass
class VolcengineAsrResult:
    text: str
    lang: str | None = None


def _is_configured(value: str | None) -> bool:
    if not value:
        return False
    stripped = value.strip()
    return bool(stripped) and not (stripped.startswith("${") and stripped.endswith("}"))


class VolcengineAsrClient:
    def __init__(
        self,
        *,
        app_key: str,
        access_key: str,
        secret_key: str,
        submit_endpoint: str,
        query_endpoint: str,
        resource_id: str,
        model_name: str,
        uid: str,
        language: str | None,
        request_timeout_seconds: int,
        query_interval_seconds: float,
        query_timeout_seconds: int,
    ) -> None:
        self.app_key = app_key
        self.access_key = access_key
        self.secret_key = secret_key
        self.submit_endpoint = submit_endpoint
        self.query_endpoint = query_endpoint
        self.resource_id = resource_id
        self.model_name = model_name
        self.uid = uid
        self.language = language
        self.request_timeout_seconds = request_timeout_seconds
        self.query_interval_seconds = query_interval_seconds
        self.query_timeout_seconds = query_timeout_seconds

    def is_enabled(self) -> bool:
        return all(
            _is_configured(value)
            for value in (self.app_key, self.access_key, self.secret_key)
        )

    def transcribe_url(self, audio_url: str, *, language: str | None = None) -> VolcengineAsrResult:
        if not self.is_enabled():
            raise VolcengineAsrError("火山引擎 ASR 未配置 app_key/access_key/secret_key")

        request_id = str(uuid.uuid4())
        submit_payload = {
            "user": {"uid": self.uid},
            "audio": {
                "url": audio_url,
                "format": self._infer_format(audio_url),
            },
            "request": {
                "model_name": self.model_name,
                "show_utterances": True,
            },
        }
        if language or self.language:
            submit_payload["request"]["language"] = language or self.language

        logger.info(f"提交火山引擎 ASR 任务: {audio_url}")
        submit_resp = requests.post(
            self.submit_endpoint,
            headers=self._build_headers(request_id),
            json=submit_payload,
            timeout=self.request_timeout_seconds,
        )
        submit_resp.raise_for_status()
        submit_data = submit_resp.json()
        self._raise_if_api_error(submit_data, "提交")

        started_at = time.monotonic()
        while time.monotonic() - started_at < self.query_timeout_seconds:
            time.sleep(self.query_interval_seconds)
            query_resp = requests.get(
                self.query_endpoint,
                headers=self._build_headers(request_id),
                timeout=self.request_timeout_seconds,
            )
            query_resp.raise_for_status()
            query_data = query_resp.json()
            self._raise_if_api_error(query_data, "查询")

            text = self._extract_text(query_data)
            if text:
                return VolcengineAsrResult(
                    text=text,
                    lang=self._extract_language(query_data, language or self.language),
                )

            status = self._extract_status(query_data)
            if status in _FAILED_STATUSES:
                raise VolcengineAsrError(f"火山引擎 ASR 任务失败: {json.dumps(query_data, ensure_ascii=False)[:500]}")
            if status in _SUCCESS_STATUSES:
                raise VolcengineAsrError("火山引擎 ASR 返回成功状态，但未解析到文本")

        raise VolcengineAsrError("火山引擎 ASR 查询超时")

    def _build_headers(self, request_id: str) -> dict[str, str]:
        return {
            "Content-Type": "application/json",
            "X-Api-App-Key": self.app_key,
            "X-Api-Access-Key": self.access_key,
            "X-Api-Secret-Key": self.secret_key,
            "X-Api-Resource-Id": self.resource_id,
            "X-Api-Request-Id": request_id,
        }

    @staticmethod
    def _infer_format(audio_url: str) -> str:
        path = urlparse(audio_url).path.lower()
        if "." in path:
            suffix = path.rsplit(".", 1)[-1]
            if suffix:
                return suffix
        return "mp3"

    @staticmethod
    def _extract_status(data: object) -> str | None:
        if isinstance(data, dict):
            for key in ("status", "task_status", "state"):
                value = data.get(key)
                if isinstance(value, str):
                    return value.strip().lower()
            for value in data.values():
                nested = VolcengineAsrClient._extract_status(value)
                if nested:
                    return nested
        elif isinstance(data, list):
            for item in data:
                nested = VolcengineAsrClient._extract_status(item)
                if nested:
                    return nested
        return None

    @staticmethod
    def _extract_text(data: object) -> str:
        if isinstance(data, dict):
            if "utterances" in data and isinstance(data["utterances"], list):
                parts: list[str] = []
                for item in data["utterances"]:
                    if isinstance(item, dict):
                        candidate = item.get("text") or item.get("utterance")
                        if isinstance(candidate, str) and candidate.strip():
                            parts.append(candidate.strip())
                if parts:
                    return "\n".join(parts)

            direct_text = data.get("text")
            if isinstance(direct_text, str) and len(direct_text.strip()) > 10:
                return direct_text.strip()

            for key in ("result", "data", "payload_msg", "payload"):
                if key in data:
                    nested = data[key]
                    if isinstance(nested, str):
                        try:
                            nested = json.loads(nested)
                        except json.JSONDecodeError:
                            if len(nested.strip()) > 10:
                                return nested.strip()
                            continue
                    extracted = VolcengineAsrClient._extract_text(nested)
                    if extracted:
                        return extracted

        elif isinstance(data, list):
            parts = [VolcengineAsrClient._extract_text(item) for item in data]
            parts = [part for part in parts if part]
            if parts:
                return "\n".join(parts)
        return ""

    @staticmethod
    def _extract_language(data: object, fallback: str | None) -> str | None:
        if isinstance(data, dict):
            for key in ("language", "lang"):
                value = data.get(key)
                if isinstance(value, str) and value.strip():
                    return value.strip()
            for value in data.values():
                nested = VolcengineAsrClient._extract_language(value, fallback)
                if nested:
                    return nested
        elif isinstance(data, list):
            for item in data:
                nested = VolcengineAsrClient._extract_language(item, fallback)
                if nested:
                    return nested
        return fallback

    @staticmethod
    def _raise_if_api_error(data: object, phase: str) -> None:
        if not isinstance(data, dict):
            return
        code = data.get("code")
        if code in (0, "0", None):
            return
        message = data.get("message") or data.get("msg") or data.get("error")
        raise VolcengineAsrError(f"火山引擎 ASR {phase}失败: code={code}, message={message}")
