"""Multi-provider LLM configuration, model discovery, and protocol adapters."""
import base64
import io
import ipaddress
import json
import os
import re
import socket
import sqlite3
import time
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field

import app as core

router = APIRouter()

PROVIDERS = {
    "gemini": {
        "label": "Google Gemini",
        "default_base_url": "https://generativelanguage.googleapis.com/v1beta",
        "default_model": "gemini-2.5-flash",
        "default_currency": "USD",
    },
    "openai": {
        "label": "OpenAI 兼容接口",
        "default_base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "default_model": "gemini-2.5-flash",
        "default_currency": "USD",
    },
    "deepseek": {
        "label": "DeepSeek",
        "default_base_url": "https://api.deepseek.com",
        "default_model": "deepseek-flash",
        "default_currency": "CNY",
    },
}

THINKING_LEVELS = ("auto", "off", "minimal", "low", "medium", "high")
ThinkingLevel = Literal["auto", "off", "minimal", "low", "medium", "high"]
ProviderName = Literal["gemini", "openai", "deepseek"]
MODEL_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$")
BLOCKED_HOSTS = {
    "169.254.169.254",
    "100.100.100.200",
    "metadata.google.internal",
    "metadata.goog",
    "0.0.0.0",
    "fd00:ec2::254",
}
LOCAL_HTTP_HOSTS = {"127.0.0.1", "localhost", "::1"}
GEMINI_BLOCKED_REASONS = {
    "SAFETY",
    "RECITATION",
    "PROHIBITED_CONTENT",
    "BLOCKLIST",
    "SPII",
    "IMAGE_SAFETY",
    "IMAGE_PROHIBITED_CONTENT",
}
DEEPSEEK_FLASH_MODELS = {"deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"}


class ApiConfigInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: ProviderName
    base_url: str = Field(default="", max_length=300)
    api_key: str = Field(default="", max_length=500)
    keep_existing_key: bool = True
    clear_api_key: bool = False
    model: str = Field(min_length=1, max_length=160)
    grading_thinking: ThinkingLevel = "low"
    paper_thinking: ThinkingLevel = "high"
    feedback_thinking: ThinkingLevel = "off"
    price_currency: Literal["USD", "CNY"] = "USD"
    price_input_miss: float | None = Field(default=None, ge=0, le=100000, allow_inf_nan=False)
    price_input_hit: float | None = Field(default=None, ge=0, le=100000, allow_inf_nan=False)
    price_output: float | None = Field(default=None, ge=0, le=100000, allow_inf_nan=False)


class ApiModelsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: ProviderName
    base_url: str = Field(default="", max_length=300)
    api_key: str = Field(default="", max_length=500)
    use_saved_key: bool = True


class ApiTestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: ProviderName
    base_url: str = Field(default="", max_length=300)
    api_key: str = Field(default="", max_length=500)
    use_saved_key: bool = True
    model: str = Field(min_length=1, max_length=160)
    grading_thinking: ThinkingLevel = "low"
    test_vision: bool = True


def mask_api_key(key: str) -> str:
    value = (key or "").strip()
    if not value:
        return ""
    if len(value) >= 10:
        return f"{value[:4]}••••{value[-4:]}"
    return "••••••••"


def _parse_ip_literal(host: str):
    try:
        return ipaddress.ip_address(host)
    except ValueError:
        pass
    # Catch non-canonical IPv4 literals (e.g. 127.1, 2130706433, 0x7f000001) accepted by glibc getaddrinfo.
    if host and all(ch in "0123456789abcdefABCDEFxX." for ch in host):
        try:
            return ipaddress.IPv4Address(socket.inet_aton(host))
        except OSError:
            pass
    return None


_TUN_FAKE_IP_NET = ipaddress.IPv4Network("198.18.0.0/15")


def _is_blocked_ip(host: str, *, allow_local: bool = False, allow_tun_fake_ip: bool = False) -> bool:
    ip = _parse_ip_literal(host)
    if ip is None:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if str(ip) in BLOCKED_HOSTS:
        return True
    if allow_local and ip.is_loopback:
        return False
    if allow_tun_fake_ip and isinstance(ip, ipaddress.IPv4Address) and ip in _TUN_FAKE_IP_NET:
        return False
    return (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_unspecified
        or ip.is_multicast
        or ip.is_reserved
        or not ip.is_global
    )


def _assert_safe_host(host: str, *, allow_local: bool = False):
    clean = (host or "").lower().rstrip(".")
    if not clean:
        raise ValueError("接口地址格式无效")
    if (
        clean in BLOCKED_HOSTS
        or clean.endswith((".internal", ".local"))
        or (not allow_local and (clean in LOCAL_HTTP_HOSTS or clean.endswith(".localhost")))
        or _is_blocked_ip(clean, allow_local=allow_local)
    ):
        raise ValueError("不允许使用该接口地址")
    if _parse_ip_literal(clean) is not None:
        return
    try:
        infos = socket.getaddrinfo(clean, None, type=socket.SOCK_STREAM)
    except OSError:
        return
    for info in infos:
        if _is_blocked_ip(info[4][0], allow_local=allow_local, allow_tun_fake_ip=True):
            raise ValueError("不允许使用该接口地址")


def _assert_safe_request_url(url: str):
    parts = urlsplit((url or "").strip())
    allow_local = os.getenv("COOKIE_SECURE", "false").lower() != "true"
    _assert_safe_host(parts.hostname or "", allow_local=allow_local)


def validate_base_url(url: str, provider: str) -> str:
    raw = (url or "").strip().rstrip("/")
    if not raw:
        raise ValueError("接口地址不能为空")
    if provider == "gemini" and raw == "https://generativelanguage.googleapis.com":
        raw = "https://generativelanguage.googleapis.com/v1beta"
    if provider in {"openai", "deepseek"} and raw.endswith("/chat/completions"):
        raw = raw[: -len("/chat/completions")].rstrip("/")
    parts = urlsplit(raw)
    if parts.username or parts.password or parts.query or parts.fragment:
        raise ValueError("接口地址不能包含账号密码、查询参数或片段标识")
    host = (parts.hostname or "").lower().rstrip(".")
    if not host:
        raise ValueError("接口地址格式无效")
    allow_local_http = os.getenv("COOKIE_SECURE", "false").lower() != "true"
    if parts.scheme == "https":
        pass
    elif parts.scheme == "http" and allow_local_http and host in LOCAL_HTTP_HOSTS:
        pass
    else:
        raise ValueError("接口地址必须使用 HTTPS（仅本地 HTTP 调试模式允许 localhost）")
    _assert_safe_host(host, allow_local=allow_local_http)
    return raw


def validate_model_id(model: str, provider: str) -> str:
    clean = (model or "").strip()
    if provider == "gemini" and clean.startswith("models/"):
        clean = clean[len("models/") :]
    if not clean:
        raise ValueError("模型名称不能为空")
    if ".." in clean or not MODEL_PATTERN.fullmatch(clean):
        raise ValueError("模型名称格式无效")
    return clean


def _read_settings_row(conn=None):
    if conn is not None:
        try:
            return conn.execute("SELECT * FROM api_settings WHERE id=1").fetchone()
        except sqlite3.OperationalError:
            return None
    if core.DB.exists():
        try:
            with core.db() as c:
                return c.execute("SELECT * FROM api_settings WHERE id=1").fetchone()
        except sqlite3.OperationalError:
            return None
    return None


def get_effective_config(conn=None) -> dict:
    row = _read_settings_row(conn)
    if row is not None:
        provider = row["provider"] if row["provider"] in PROVIDERS else "deepseek"
        preset = PROVIDERS[provider]
        base_url = (row["base_url"] or preset["default_base_url"]).strip().rstrip("/")
        model = (row["model"] or preset["default_model"]).strip()
        api_key = (row["api_key"] or "").strip()
        return {
            "provider": provider,
            "provider_label": preset["label"],
            "base_url": base_url,
            "api_key": api_key,
            "api_key_source": "database" if api_key else "none",
            "model": model,
            "grading_thinking": row["grading_thinking"] if row["grading_thinking"] in THINKING_LEVELS else "low",
            "paper_thinking": row["paper_thinking"] if row["paper_thinking"] in THINKING_LEVELS else "high",
            "feedback_thinking": row["feedback_thinking"] if row["feedback_thinking"] in THINKING_LEVELS else "off",
            "price_currency": (row["price_currency"] or preset["default_currency"]).strip()[:12] or preset["default_currency"],
            "price_input_miss": row["price_input_miss"],
            "price_input_hit": row["price_input_hit"],
            "price_output": row["price_output"],
            "updated": row["updated"],
        }

    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    deepseek_key = os.getenv("DEEPSEEK_API_KEY", "").strip()
    if gemini_key and not deepseek_key:
        preset = PROVIDERS["gemini"]
        return {
            "provider": "gemini",
            "provider_label": preset["label"],
            "base_url": (os.getenv("GEMINI_BASE_URL", "") or preset["default_base_url"]).strip().rstrip("/"),
            "api_key": gemini_key,
            "api_key_source": "env",
            "model": (os.getenv("GEMINI_MODEL", "") or preset["default_model"]).strip(),
            "grading_thinking": "low",
            "paper_thinking": "high",
            "feedback_thinking": "off",
            "price_currency": preset["default_currency"],
            "price_input_miss": None,
            "price_input_hit": None,
            "price_output": None,
            "updated": None,
        }

    preset = PROVIDERS["deepseek"]
    return {
        "provider": "deepseek",
        "provider_label": preset["label"],
        "base_url": (os.getenv("DEEPSEEK_BASE_URL", "") or preset["default_base_url"]).strip().rstrip("/"),
        "api_key": deepseek_key,
        "api_key_source": "env" if deepseek_key else "none",
        "model": (os.getenv("DEEPSEEK_MODEL", "") or preset["default_model"]).strip(),
        "grading_thinking": "low",
        "paper_thinking": "high",
        "feedback_thinking": "off",
        "price_currency": preset["default_currency"],
        "price_input_miss": None,
        "price_input_hit": None,
        "price_output": None,
        "updated": None,
    }


def is_api_configured(conn=None) -> bool:
    return bool(get_effective_config(conn)["api_key"])


def cache_profile(conn=None) -> dict:
    cfg = get_effective_config(conn)
    return {
        "provider": cfg["provider"],
        "base_url": cfg["base_url"],
        "model": cfg["model"],
        "paper_thinking": cfg["paper_thinking"],
    }


def sanitize_config(cfg: dict) -> dict:
    return {
        "provider": cfg["provider"],
        "provider_label": cfg["provider_label"],
        "base_url": cfg["base_url"],
        "model": cfg["model"],
        "has_api_key": bool(cfg["api_key"]),
        "api_key_masked": mask_api_key(cfg["api_key"]),
        "api_key_source": cfg["api_key_source"],
        "grading_thinking": cfg["grading_thinking"],
        "paper_thinking": cfg["paper_thinking"],
        "feedback_thinking": cfg["feedback_thinking"],
        "price_currency": cfg["price_currency"],
        "price_input_miss": cfg["price_input_miss"],
        "price_input_hit": cfg["price_input_hit"],
        "price_output": cfg["price_output"],
        "updated": cfg["updated"],
        "presets": PROVIDERS,
    }


def thinking_for_kind(cfg: dict, kind: str, thinking_override: str | None = None) -> str:
    if thinking_override in THINKING_LEVELS:
        return thinking_override
    if kind == "feedback":
        return cfg["feedback_thinking"]
    if kind in {"paper_solve", "paper_question", "paper_resolve", "paper_diagram"}:
        return cfg["paper_thinking"]
    return cfg["grading_thinking"]


def _gemini_thinking_config(model: str, level: str) -> dict:
    if level == "auto":
        return {}
    clean = model.lower().removeprefix("models/")
    if clean.startswith("gemini-4"):
        mapped = "low" if level in {"off", "minimal", "low"} else level
        return {"thinkingConfig": {"thinkingLevel": mapped}}
    if clean.startswith("gemini-3"):
        mapped = "minimal" if level in {"off", "minimal"} else level
        return {"thinkingConfig": {"thinkingLevel": mapped}}
    if clean.startswith("gemini-2.5"):
        if level == "off":
            budget = 128 if "pro" in clean else 0
        else:
            budget = {"minimal": 512, "low": 1024, "medium": 8192, "high": 24576}[level]
        return {"thinkingConfig": {"thinkingBudget": budget}}
    return {}


def _openai_reasoning_effort(model: str, level: str) -> str | None:
    if level == "auto":
        return None
    clean = model.lower().removeprefix("models/").removeprefix("google/")
    if level == "off":
        if clean.startswith("gemini-4"):
            return "low"
        if clean.startswith("gemini-3"):
            return "minimal"
        if clean.startswith("gemini-2.5-pro"):
            return "low"
        if clean.startswith("gemini-2.5"):
            return "none"
        return None
    if level == "minimal" and clean.startswith("gemini-4"):
        return "low"
    return level


def _deepseek_thinking_fields(level: str) -> dict:
    if level == "off":
        return {"thinking": {"type": "disabled"}}
    if level == "auto":
        return {"thinking": {"type": "enabled"}}
    effort = "low" if level == "minimal" else level
    return {"thinking": {"type": "enabled"}, "reasoning_effort": effort}


_INVALID_JSON_ESCAPE_RE = re.compile(r'(?<!\\)((?:\\\\)*)\\(?!["\\/bfnrt]|u[0-9a-fA-F]{4})')
_CTRL_F_LATEX_RE = re.compile(r"\x0c(?=[A-Za-z])")
_CTRL_B_LATEX_RE = re.compile(r"\x08(?=[A-Za-z])")
_CTRL_R_LATEX_RE = re.compile(r"\r(?=(?:ight|ho|m|angle|arrow|ceil|floor)(?![A-Za-z]))")
_CTRL_T_LATEX_RE = re.compile(r"\t(?=(?:imes|ext|extbf|extrm|frac|riangle|heta|an|o|op|au|herefore)(?![A-Za-z]))")
_CTRL_N_LATEX_RE = re.compile(r"\n(?=(?:eq|otin|abla|leq|geq|mid)(?![A-Za-z]))")
_NON_TRANSIENT_429_HINTS = ("quota", "billing", "balance", "credit", "insufficient", "exceeded your current", "payment")


def _restore_latex_controls(obj):
    if isinstance(obj, str):
        if any(ch in obj for ch in ("\x0c", "\x08", "\r", "\t", "\n")):
            obj = _CTRL_F_LATEX_RE.sub(r"\\f", obj)
            obj = _CTRL_B_LATEX_RE.sub(r"\\b", obj)
            obj = _CTRL_R_LATEX_RE.sub(r"\\r", obj)
            obj = _CTRL_T_LATEX_RE.sub(r"\\t", obj)
            obj = _CTRL_N_LATEX_RE.sub(r"\\n", obj)
        return obj
    if isinstance(obj, list):
        return [_restore_latex_controls(item) for item in obj]
    if isinstance(obj, dict):
        return {k: _restore_latex_controls(v) for k, v in obj.items()}
    return obj


def _try_loads_with_latex_repair(candidate: str):
    try:
        return json.loads(candidate)
    except json.JSONDecodeError:
        repaired = _INVALID_JSON_ESCAPE_RE.sub(r"\1\\\\", candidate)
        if repaired != candidate:
            return json.loads(repaired)
        raise


def parse_json_content(raw_text: str):
    if not isinstance(raw_text, str):
        return json.loads(raw_text)
    try:
        return _restore_latex_controls(_try_loads_with_latex_repair(raw_text))
    except json.JSONDecodeError as first_exc:
        stripped = raw_text.strip()
        match = re.search(r"```(?:json)?\s*\n?([\s\S]*?)\n?```", stripped, re.IGNORECASE)
        if match:
            try:
                return _restore_latex_controls(_try_loads_with_latex_repair(match.group(1).strip()))
            except json.JSONDecodeError:
                pass
        start, end = stripped.find("{"), stripped.rfind("}")
        if start != -1 and end > start and (start > 0 or end < len(stripped) - 1):
            try:
                return _restore_latex_controls(_try_loads_with_latex_repair(stripped[start : end + 1]))
            except json.JSONDecodeError:
                pass
        raise first_exc


def _is_retryable_status(response) -> bool:
    code = response.status_code
    if code == 503:
        return True
    if code == 429:
        try:
            body_text = (response.text or "").lower()
        except Exception:
            body_text = ""
        return not any(token in body_text for token in _NON_TRANSIENT_429_HINTS)
    return False


def _retry_delay_seconds(response, attempt: int) -> float:
    if response is not None:
        raw = response.headers.get("retry-after")
        if raw:
            try:
                return min(max(float(raw.strip()), 0.2), 3.0)
            except ValueError:
                pass
    return min(0.8 * (2**attempt), 3.0)


def _post_with_transient_retry(url: str, *, headers: dict, json_body: dict, timeout_s: float):
    """Retry only unbilled pre-inference transient errors (ConnectError/ConnectTimeout/503/rate-limit 429).

    Never retries ReadTimeout or 500/502/504 where the provider may have already billed tokens.
    """
    _assert_safe_request_url(url)
    max_retries = 2
    for attempt in range(max_retries + 1):
        try:
            with core.httpx.Client(timeout=core.httpx.Timeout(timeout_s, connect=15), follow_redirects=False) as client:
                response = client.post(url, headers=headers, json=json_body)
        except (core.httpx.ConnectError, core.httpx.ConnectTimeout):
            if attempt >= max_retries:
                raise
            time.sleep(_retry_delay_seconds(None, attempt))
            continue
        if _is_retryable_status(response) and attempt < max_retries:
            time.sleep(_retry_delay_seconds(response, attempt))
            continue
        return response


def _raise_gemini_http_error(response):
    status = response.status_code
    err = {}
    try:
        payload = response.json()
        if isinstance(payload, dict):
            err = payload.get("error") or {}
    except Exception:
        err = {}
    err_dump = json.dumps(err, ensure_ascii=False).upper() if err else ""
    msg_lower = str(err.get("message", "")).lower()
    if status == 400:
        if "API_KEY_INVALID" in err_dump or "api key not valid" in msg_lower or "invalid api key" in msg_lower:
            raise ValueError("API 密钥无效，请核对后重试")
        if any(token in msg_lower for token in ("thinking", "budget", "level")):
            raise ValueError("当前模型不支持所选思考强度，请切换为“默认(自动)”或其他强度后重试")
        raise ValueError("模型接口拒绝了请求，请检查模型名称、图片输入能力或思考强度设置")
    if status in (401, 403):
        raise ValueError("API 密钥无效或无访问权限")
    if status == 404:
        raise ValueError("未找到该模型或接口路径，请检查模型名称与接口地址")
    if status == 429:
        raise ValueError("API 请求被限流或免费/美元额度不足")
    raise ValueError(f"模型服务返回 HTTP {status}")


def _raise_openai_http_error(response):
    status = response.status_code
    err = {}
    try:
        payload = response.json()
        if isinstance(payload, dict):
            err = payload.get("error") if isinstance(payload.get("error"), dict) else {}
    except Exception:
        err = {}
    msg_lower = str(err.get("message", "")).lower()
    if status == 400:
        if any(token in msg_lower for token in ("thinking", "reasoning_effort", "reasoning")):
            raise ValueError("当前模型不支持所选思考强度，请切换为“默认(自动)”或其他强度后重试")
        if any(token in msg_lower for token in ("image", "vision", "multimodal")):
            raise ValueError("当前模型可能不支持图片输入，请改选支持视觉识别的模型")
    if status == 429 and any(token in msg_lower for token in _NON_TRANSIENT_429_HINTS):
        raise ValueError("API 余额或额度不足，请检查账号配额")
    messages = {
        401: "API 密钥无效",
        402: "API 余额不足",
        403: "API 无访问权限",
        404: "未找到该模型或接口路径，请检查模型名称与接口地址",
        429: "API 请求被限流或额度不足",
        400: "模型接口拒绝了请求，请核对模型名称、图片输入能力或思考强度设置",
    }
    raise ValueError(messages.get(status, f"模型服务返回 HTTP {status}"))


def invoke_llm(
    cfg: dict,
    kind: str,
    prompt: str,
    images=(),
    *,
    max_tokens: int | None = None,
    timeout_s: float = 180,
    thinking_override: str | None = None,
) -> dict:
    api_key = (cfg.get("api_key") or "").strip()
    if not api_key:
        raise ValueError("尚未配置模型 API 密钥。请管理员在「账号设置 → 模型与 API 配置」中填写并保存。")
    provider = cfg["provider"]
    base_url = cfg["base_url"].rstrip("/")
    model = validate_model_id(cfg["model"], provider)
    level = thinking_for_kind(cfg, kind, thinking_override)
    out_tokens = max_tokens if max_tokens is not None else (2000 if kind == "feedback" else 32000)

    if provider == "gemini":
        parts = [{"text": prompt}]
        for image_bytes in images:
            parts.append(
                {
                    "inlineData": {
                        "mimeType": "image/jpeg",
                        "data": base64.b64encode(image_bytes).decode("ascii"),
                    }
                }
            )
        generation_config = {
            "responseMimeType": "application/json",
            "maxOutputTokens": out_tokens,
            **_gemini_thinking_config(model, level),
        }
        response = _post_with_transient_retry(
            f"{base_url}/models/{model}:generateContent",
            headers={"x-goog-api-key": api_key},
            json_body={"contents": [{"role": "user", "parts": parts}], "generationConfig": generation_config},
            timeout_s=timeout_s,
        )
        if response.status_code != 200:
            _raise_gemini_http_error(response)
        payload = response.json()
        meta = payload.get("usageMetadata") or {}
        prompt_tokens = meta.get("promptTokenCount")
        cand_tokens = 0 if meta.get("candidatesTokenCount") is None else meta.get("candidatesTokenCount")
        thoughts = 0 if meta.get("thoughtsTokenCount") is None else meta.get("thoughtsTokenCount")
        cached = 0 if meta.get("cachedContentTokenCount") is None else meta.get("cachedContentTokenCount")
        usage = {}
        if all(type(v) is int and v >= 0 for v in (prompt_tokens, cand_tokens, thoughts, cached)):
            usage = {
                "prompt_tokens": prompt_tokens,
                "completion_tokens": cand_tokens + thoughts,
                "prompt_cache_hit_tokens": min(cached, prompt_tokens),
            }
            if "thoughtsTokenCount" in meta or thoughts > 0:
                usage["completion_tokens_details"] = {"reasoning_tokens": thoughts}
        candidates = payload.get("candidates") or []
        blocked_reason = ""
        finish_reason = None
        raw_text = ""
        if not candidates:
            prompt_feedback = payload.get("promptFeedback") or {}
            if prompt_feedback.get("blockReason"):
                blocked_reason = "模型安全策略拦截了本次请求，请检查内容后重试。"
            else:
                blocked_reason = "模型没有返回有效候选结果，请稍后重试。"
        else:
            candidate = candidates[0] or {}
            finish_reason = candidate.get("finishReason")
            if finish_reason in GEMINI_BLOCKED_REASONS:
                blocked_reason = "模型安全策略拦截了本次输出，请检查内容后重试。"
            else:
                raw_parts = (candidate.get("content") or {}).get("parts") or []
                raw_text = "".join(
                    part.get("text", "")
                    for part in raw_parts
                    if isinstance(part, dict) and not part.get("thought") and isinstance(part.get("text"), str)
                )
        return {
            "raw_text": raw_text,
            "actual_model": payload.get("modelVersion") or model,
            "usage": usage,
            "response_id": payload.get("responseId") if isinstance(payload.get("responseId"), str) else None,
            "truncated": finish_reason == "MAX_TOKENS",
            "blocked_reason": blocked_reason,
        }

    content = [{"type": "text", "text": prompt}]
    for image_bytes in images:
        image_url = {"url": "data:image/jpeg;base64," + base64.b64encode(image_bytes).decode()}
        if provider == "deepseek":
            image_url["detail"] = "original"
        content.append({"type": "image_url", "image_url": image_url})
    body = {
        "model": model,
        "messages": [{"role": "user", "content": content}],
        "response_format": {"type": "json_object"},
        "max_tokens": out_tokens,
    }
    if provider == "deepseek":
        body.update(_deepseek_thinking_fields(level))
    else:
        effort = _openai_reasoning_effort(model, level)
        if effort is not None:
            body["reasoning_effort"] = effort
    response = _post_with_transient_retry(
        f"{base_url}/chat/completions",
        headers={"Authorization": "Bearer " + api_key},
        json_body=body,
        timeout_s=timeout_s,
    )
    if response.status_code != 200:
        _raise_openai_http_error(response)
    payload = response.json()
    choices = payload.get("choices") or []
    blocked_reason = ""
    raw_text = None
    truncated = False
    if not choices:
        blocked_reason = "模型没有返回有效候选结果，请稍后重试。"
    else:
        choice = choices[0] or {}
        message = choice.get("message") or {}
        if choice.get("finish_reason") == "content_filter" or message.get("refusal"):
            blocked_reason = "模型安全策略拦截了本次输出，请检查内容后重试。"
        else:
            raw_text = message.get("content")
            truncated = choice.get("finish_reason") == "length"
    return {
        "raw_text": raw_text,
        "actual_model": payload.get("model") or model,
        "usage": payload.get("usage") or {},
        "response_id": payload.get("id") if isinstance(payload.get("id"), str) else None,
        "truncated": truncated,
        "blocked_reason": blocked_reason,
    }


def _same_origin_host(url_a: str, url_b: str) -> bool:
    host_a = (urlsplit((url_a or "").strip()).hostname or "").lower().rstrip(".")
    host_b = (urlsplit((url_b or "").strip()).hostname or "").lower().rstrip(".")
    return bool(host_a and host_a == host_b)


def _resolve_request_key(provider: str, base_url: str, raw_key: str, use_saved_key: bool, conn=None) -> str:
    key = (raw_key or "").strip()
    if key:
        return key
    if use_saved_key:
        current = get_effective_config(conn)
        if current["provider"] == provider and current["api_key"]:
            if not _same_origin_host(base_url, current["base_url"]):
                raise HTTPException(422, "修改接口域名时请重新输入 API 密钥")
            return current["api_key"]
    raise HTTPException(422, "请先输入当前服务商的 API 密钥")


def _model_sort_key(model_id: str):
    lower = model_id.lower()
    if lower.startswith("gemini-4"):
        rank = 0
    elif lower.startswith("gemini-3"):
        rank = 1
    elif lower.startswith("gemini-2.5"):
        rank = 2
    elif lower.startswith("gemini-"):
        rank = 3
    elif lower.startswith("deepseek-"):
        rank = 4
    elif lower.startswith(("gpt-", "o1", "o3", "o4")):
        rank = 5
    else:
        rank = 9
    return (rank, lower)


def fetch_models(provider: str, base_url: str, api_key: str) -> list[dict]:
    _assert_safe_request_url(base_url)
    items = {}
    with core.httpx.Client(timeout=core.httpx.Timeout(20, connect=10), follow_redirects=False) as client:
        if provider == "gemini":
            page_token = None
            for _ in range(3):
                params = {"pageSize": 100}
                if page_token:
                    params["pageToken"] = page_token
                response = client.get(
                    f"{base_url}/models",
                    headers={"x-goog-api-key": api_key},
                    params=params,
                )
                if response.status_code != 200:
                    _raise_gemini_http_error(response)
                payload = response.json()
                for entry in payload.get("models") or []:
                    methods = entry.get("supportedGenerationMethods") or []
                    if "generateContent" not in methods:
                        continue
                    model_id = str(entry.get("name") or "").removeprefix("models/").strip()
                    if not model_id or any(x in model_id.lower() for x in ("embedding", "imagen", "veo", "aqa", "tts")):
                        continue
                    lower = model_id.lower()
                    items[model_id] = {
                        "id": model_id,
                        "label": str(entry.get("displayName") or model_id),
                        "thinking": bool(entry.get("thinking")) or lower.startswith(("gemini-2.5", "gemini-3", "gemini-4")),
                    }
                page_token = payload.get("nextPageToken")
                if not page_token:
                    break
        else:
            response = client.get(
                f"{base_url}/models",
                headers={"Authorization": "Bearer " + api_key},
            )
            if response.status_code != 200:
                _raise_openai_http_error(response)
            payload = response.json()
            strip_google_prefix = "generativelanguage.googleapis.com" in base_url
            for entry in payload.get("data") or []:
                raw_id = str(entry.get("id") or "").strip()
                if not raw_id:
                    continue
                model_id = raw_id.removeprefix("models/") if strip_google_prefix else raw_id
                if "embedding" in model_id.lower():
                    continue
                lower = model_id.lower()
                items[model_id] = {
                    "id": model_id,
                    "label": model_id,
                    "thinking": lower.startswith(("gemini-2.5", "gemini-3", "gemini-4", "deepseek-r", "deepseek-v", "deepseek-flash", "o1", "o3", "o4")),
                }
    return sorted(items.values(), key=lambda item: _model_sort_key(item["id"]))


@router.get("/api/admin/api-config")
def get_api_config(auth=Depends(core.administrator)):
    return sanitize_config(get_effective_config())


@router.put("/api/admin/api-config")
def update_api_config(body: ApiConfigInput, auth=Depends(core.administrator)):
    preset = PROVIDERS[body.provider]
    try:
        base_url = validate_base_url(body.base_url.strip() or preset["default_base_url"], body.provider)
        model = validate_model_id(body.model, body.provider)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    prices = (body.price_input_miss, body.price_input_hit, body.price_output)
    present_prices = sum(v is not None for v in prices)
    if present_prices not in (0, 3):
        raise HTTPException(422, "若配置估算单价，请完整填写输入未命中、缓存命中和输出三项单价；不需要时请全部留空。")
    with core.db() as c:
        c.execute("BEGIN IMMEDIATE")
        current = get_effective_config(c)
        if body.clear_api_key:
            final_key = ""
        elif body.api_key.strip():
            final_key = body.api_key.strip()
        elif body.keep_existing_key and current["provider"] == body.provider and current["api_key"]:
            if not _same_origin_host(base_url, current["base_url"]):
                raise HTTPException(422, "修改接口域名时请重新输入 API 密钥")
            final_key = current["api_key"]
        else:
            raise HTTPException(422, "切换服务商或首次配置时请填写 API 密钥")
        now = time.time()
        c.execute(
            """INSERT INTO api_settings(
                 id,provider,base_url,api_key,model,grading_thinking,paper_thinking,feedback_thinking,
                 price_currency,price_input_miss,price_input_hit,price_output,updated
               ) VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 provider=excluded.provider,base_url=excluded.base_url,api_key=excluded.api_key,
                 model=excluded.model,grading_thinking=excluded.grading_thinking,
                 paper_thinking=excluded.paper_thinking,feedback_thinking=excluded.feedback_thinking,
                 price_currency=excluded.price_currency,price_input_miss=excluded.price_input_miss,
                 price_input_hit=excluded.price_input_hit,price_output=excluded.price_output,
                 updated=excluded.updated""",
            (
                body.provider,
                base_url,
                final_key,
                model,
                body.grading_thinking,
                body.paper_thinking,
                body.feedback_thinking,
                body.price_currency,
                body.price_input_miss,
                body.price_input_hit,
                body.price_output,
                now,
            ),
        )
        saved = get_effective_config(c)
    return sanitize_config(saved)


@router.post("/api/admin/api-config/models")
def list_provider_models(body: ApiModelsRequest, auth=Depends(core.administrator)):
    preset = PROVIDERS[body.provider]
    try:
        base_url = validate_base_url(body.base_url.strip() or preset["default_base_url"], body.provider)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    api_key = _resolve_request_key(body.provider, base_url, body.api_key, body.use_saved_key)
    try:
        models = fetch_models(body.provider, base_url, api_key)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except core.httpx.TimeoutException as exc:
        raise HTTPException(502, "获取模型列表超时，请检查网络与接口地址") from exc
    except core.httpx.RequestError as exc:
        raise HTTPException(502, "无法连接模型服务，请检查网络和接口地址") from exc
    return {"models": models, "base_url": base_url}


@router.post("/api/admin/api-config/test")
def test_provider_connection(body: ApiTestRequest, auth=Depends(core.administrator)):
    preset = PROVIDERS[body.provider]
    try:
        base_url = validate_base_url(body.base_url.strip() or preset["default_base_url"], body.provider)
        model = validate_model_id(body.model, body.provider)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    api_key = _resolve_request_key(body.provider, base_url, body.api_key, body.use_saved_key)
    images = ()
    if body.test_vision:
        buf = io.BytesIO()
        Image.new("RGB", (64, 64), "white").save(buf, "JPEG", quality=85)
        images = (buf.getvalue(),)
    temp_cfg = {
        "provider": body.provider,
        "provider_label": preset["label"],
        "base_url": base_url,
        "api_key": api_key,
        "model": model,
        "grading_thinking": body.grading_thinking,
        "paper_thinking": body.grading_thinking,
        "feedback_thinking": body.grading_thinking,
    }
    started = time.monotonic()
    try:
        test_thinking = "low" if body.grading_thinking in {"medium", "high"} else body.grading_thinking
        result = invoke_llm(
            temp_cfg,
            "grading" if body.test_vision else "feedback",
            '请直接返回合法 JSON：{"ok":true,"status":"ready"}',
            images=images,
            max_tokens=4096,
            timeout_s=35,
            thinking_override=test_thinking,
        )
        if result.get("blocked_reason"):
            raise HTTPException(502, result["blocked_reason"])
        if result.get("truncated"):
            raise HTTPException(502, "连接测试输出被截断，请检查模型最大输出限制")
        parse_json_content(result["raw_text"])
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except core.httpx.TimeoutException as exc:
        raise HTTPException(502, "连接测试超时，请检查网络或切换较低思考强度后重试") from exc
    except core.httpx.RequestError as exc:
        raise HTTPException(502, "无法连接模型服务，请检查网络和接口地址") from exc
    except (json.JSONDecodeError, TypeError) as exc:
        raise HTTPException(502, "模型已响应，但未返回有效的 JSON 格式内容") from exc
    latency_ms = round((time.monotonic() - started) * 1000)
    return {
        "ok": True,
        "latency_ms": latency_ms,
        "model": result["actual_model"],
        "usage": result["usage"],
        "vision_tested": body.test_vision,
        "message": f"连接成功（{latency_ms}ms），" + ("支持图片输入与 JSON 输出。" if body.test_vision else "支持 JSON 输出。"),
    }
