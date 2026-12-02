from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import time
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

import httpx

from .database import Database, iso
from .errors import AppError
from .security import Vault


CHANNEL_LABELS = {
    "webhook": "通用 Webhook",
    "bark": "Bark",
    "feishu": "飞书机器人",
    "dingtalk": "钉钉机器人",
    "wecom": "企业微信机器人",
    "ntfy": "ntfy",
}


def mask_url(url: str) -> str:
    parsed = urlparse(url)
    host = parsed.netloc
    path = parsed.path or ""
    if len(path) > 12:
        path = path[:6] + "····" + path[-4:]
    elif path and path != "/":
        path = "/····"
    return f"{parsed.scheme}://{host}{path}"


def normalize_bark_url(url: str) -> str:
    """Strip accidental /title/body path segments copied from the Bark app."""
    parsed = urlparse(url.strip())
    segments = [seg for seg in parsed.path.split("/") if seg]
    if len(segments) > 1 and segments[0].lower() != "push":
        return urlunparse(parsed._replace(path="/" + segments[0], query="", fragment=""))
    return url.strip()


def validate_webhook_url(url: str) -> str:
    url = url.strip()
    if not url or any(c in url for c in "\r\n\t "):
        raise ValueError("请输入有效的 HTTP/HTTPS 地址")
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("通知地址必须以 http:// 或 https:// 开头")
    return url


def _feishu_sign(secret: str, timestamp: int) -> str:
    string_to_sign = f"{timestamp}\n{secret}".encode("utf-8")
    digest = hmac.new(string_to_sign, b"", digestmod=hashlib.sha256).digest()
    return base64.b64encode(digest).decode("utf-8")


def _dingtalk_signed_url(url: str, secret: str, timestamp_ms: int) -> str:
    string_to_sign = f"{timestamp_ms}\n{secret}".encode("utf-8")
    digest = hmac.new(secret.encode("utf-8"), string_to_sign, digestmod=hashlib.sha256).digest()
    sign = base64.b64encode(digest).decode("utf-8")
    parsed = urlparse(url)
    query = dict(parse_qsl(parsed.query, keep_blank_values=True))
    query["timestamp"] = str(timestamp_ms)
    query["sign"] = sign
    return urlunparse(parsed._replace(query=urlencode(query)))


async def send_channel(
    kind: str,
    url: str,
    secret: str,
    config: dict,
    *,
    title: str,
    text: str,
    event: str = "run",
    data: dict | None = None,
    http_client: httpx.AsyncClient | None = None,
) -> None:
    logging.getLogger("httpx").setLevel(logging.WARNING)
    headers: dict[str, str] = {"User-Agent": "Shike/0.2"}
    target_url = url
    body_json: dict | None = None
    body_bytes: bytes | None = None

    if kind == "bark":
        target_url = normalize_bark_url(url)
        payload = {"title": title[:200], "body": text[:3500]}
        if config.get("group"):
            payload["group"] = str(config["group"])[:60]
        body_json = payload
    elif kind == "feishu":
        payload = {"msg_type": "text", "content": {"text": f"{title}\n\n{text}"[:4000]}}
        if secret:
            ts = int(time.time())
            payload["timestamp"] = str(ts)
            payload["sign"] = _feishu_sign(secret, ts)
        body_json = payload
    elif kind == "dingtalk":
        if secret:
            target_url = _dingtalk_signed_url(url, secret, int(time.time() * 1000))
        body_json = {"msgtype": "text", "text": {"content": f"{title}\n\n{text}"[:4000]}}
    elif kind == "wecom":
        body_json = {"msgtype": "text", "text": {"content": f"{title}\n\n{text}"[:4000]}}
    elif kind == "ntfy":
        # HTTP header values must be ASCII/Latin-1 safe; use RFC2047-like UTF-8 fallback or ASCII title.
        headers["Content-Type"] = "text/plain; charset=utf-8"
        if title:
            headers["X-Title"] = title.encode("ascii", "ignore").decode("ascii").strip() or "Shike"
        if config.get("tags"):
            headers["X-Tags"] = str(config["tags"])[:120]
        if secret:
            headers["Authorization"] = f"Bearer {secret}"
        body_bytes = f"{title}\n\n{text}"[:4000].encode("utf-8")
    else:
        payload = {
            "event": event,
            "title": title,
            "text": text,
            "timestamp": iso(),
            "data": data or {},
        }
        raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
        if secret:
            sig = hmac.new(secret.encode("utf-8"), raw, hashlib.sha256).hexdigest()
            headers["X-Shike-Signature"] = "sha256=" + sig
            headers["Authorization"] = f"Bearer {secret}"
        body_bytes = raw

    async def _post(client: httpx.AsyncClient):
        if body_json is not None:
            response = await client.post(target_url, json=body_json, headers=headers)
        else:
            response = await client.post(target_url, content=body_bytes, headers=headers)
        if response.status_code >= 400:
            raise AppError("WEBHOOK_FAILED", f"{CHANNEL_LABELS.get(kind, kind)} 返回 HTTP {response.status_code}。", 502)
        if kind in ("feishu", "dingtalk", "wecom"):
            try:
                resp_data = response.json()
            except Exception:
                resp_data = {}
            code = resp_data.get("code") if "code" in resp_data else resp_data.get("errcode")
            if code not in (None, 0):
                raise AppError("WEBHOOK_FAILED", f"{CHANNEL_LABELS.get(kind, kind)} 拒绝了通知（错误码 {code}）。", 502)

    try:
        if http_client is not None:
            await _post(http_client)
        else:
            async with httpx.AsyncClient(timeout=15, follow_redirects=False) as client:
                await _post(client)
    except AppError:
        raise
    except httpx.TimeoutException:
        raise AppError("WEBHOOK_TIMEOUT", f"{CHANNEL_LABELS.get(kind, kind)} 请求超时。", 504) from None
    except Exception:
        raise AppError("WEBHOOK_FAILED", f"无法连接到 {CHANNEL_LABELS.get(kind, kind)}，请检查地址和网络。", 502) from None


async def dispatch_webhooks(
    db: Database,
    vault: Vault,
    *,
    title: str,
    text: str,
    event: str = "run",
    data: dict | None = None,
    channel_id: str | None = None,
    http_client: httpx.AsyncClient | None = None,
) -> tuple[int, int]:
    """Send to matching enabled outbound channels (or a single channel_id for testing).
    Returns (sent_count, failed_count). Raises AppError if channel_id is explicitly given and fails.
    """
    if channel_id is not None:
        channels = [db.webhook(channel_id, private=True)]
    else:
        channels = [
            c for c in db.webhooks(private=True)
            if c["enabled"] and (event in c["events"] or "all" in c["events"])
        ]
    sent, failed = 0, 0
    for ch in channels:
        secrets_data = json.loads(vault.decrypt(ch["secretCipher"]))
        try:
            await send_channel(
                ch["kind"],
                secrets_data["url"],
                secrets_data.get("secret", ""),
                ch["config"],
                title=title,
                text=text,
                event=event,
                data=data,
                http_client=http_client,
            )
            db.webhook_delivery(ch["id"], "sent", "")
            sent += 1
        except AppError as exc:
            db.webhook_delivery(ch["id"], "failed", exc.message)
            failed += 1
            if channel_id is not None:
                raise
    return sent, failed
