from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
from types import SimpleNamespace

import httpx
import pytest

from shike.notifications import dispatch_webhooks, send_channel
from shike.watcher import match_message
from conftest import await_run, create_task, task_body


def test_outbound_webhook_crud_and_secret_masking(ready):
    res = ready.client.post(
        "/api/webhooks",
        json={
            "name": "我的 Bark",
            "kind": "bark",
            "url": "https://api.day.app/super-secret-device-key-12345",
            "secret": "my-secret-token",
            "events": ["run", "watcher"],
            "group": "拾刻",
        },
    )
    assert res.status_code == 201, res.text
    ch = res.json()
    assert ch["name"] == "我的 Bark"
    assert ch["hasSecret"] is True
    assert "super-secret-device-key" not in ch["urlPreview"]
    assert "my-secret-token" not in res.text

    # Update without resending url/secret preserves both
    upd = ready.client.put(
        "/api/webhooks/" + ch["id"],
        json={
            "name": "我的 Bark 改名",
            "kind": "bark",
            "url": "",
            "enabled": True,
            "events": ["run", "summary", "watcher"],
            "group": "告警",
        },
    )
    assert upd.status_code == 200, upd.text
    assert upd.json()["name"] == "我的 Bark 改名"
    assert upd.json()["hasSecret"] is True
    assert upd.json()["urlPreview"] == ch["urlPreview"]

    # State includes webhooks
    state = ready.client.get("/api/state").json()
    assert len(state["webhooks"]) == 1

    # Delete
    assert ready.client.delete("/api/webhooks/" + ch["id"]).status_code == 200
    assert ready.client.get("/api/webhooks").json() == []


def test_outbound_channel_formats_and_signatures():
    captured = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append((str(request.url), dict(request.headers), request.content))
        return httpx.Response(200, json={"code": 0, "errcode": 0})

    transport = httpx.MockTransport(handler)

    async def run_all():
        async with httpx.AsyncClient(transport=transport) as client:
            await send_channel("webhook", "https://example.com/hook", "sec123", {}, title="T1", text="hello", event="run", data={"a": 1}, http_client=client)
            await send_channel("bark", "https://api.day.app/key", "", {"group": "拾刻"}, title="T2", text="bark body", http_client=client)
            await send_channel("feishu", "https://open.feishu.cn/hook/abc", "fssec", {}, title="T3", text="feishu body", http_client=client)
            await send_channel("dingtalk", "https://oapi.dingtalk.com/robot/send?access_token=abc", "dtsec", {}, title="T4", text="dt body", http_client=client)
            await send_channel("wecom", "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc", "", {}, title="T5", text="wecom body", http_client=client)
            await send_channel("ntfy", "https://ntfy.sh/shike-topic", "ntfytok", {"tags": "bell"}, title="Shike Alert", text="ntfy body", http_client=client)

    asyncio.run(run_all())
    assert len(captured) == 6

    # Generic webhook signature check
    url0, hdrs0, body0 = captured[0]
    expected_sig = "sha256=" + hmac.new(b"sec123", body0, hashlib.sha256).hexdigest()
    assert hdrs0.get("x-shike-signature") == expected_sig
    assert json.loads(body0)["data"] == {"a": 1}

    # Bark JSON check
    _, _, body1 = captured[1]
    assert json.loads(body1) == {"title": "T2", "body": "bark body", "group": "拾刻"}

    # Feishu sign check
    _, _, body2 = captured[2]
    feishu_json = json.loads(body2)
    assert feishu_json["msg_type"] == "text"
    assert "sign" in feishu_json and "timestamp" in feishu_json

    # DingTalk query sign check
    url3, _, _ = captured[3]
    assert "timestamp=" in url3 and "sign=" in url3

    # WeCom check
    _, _, body4 = captured[4]
    assert json.loads(body4)["msgtype"] == "text"

    # ntfy bearer & headers check
    _, hdrs5, body5 = captured[5]
    assert hdrs5.get("authorization") == "Bearer ntfytok"
    assert hdrs5.get("x-tags") == "bell"
    assert "ntfy body" in body5.decode("utf-8")


def test_webhook_only_notify_target_and_dispatch(ready):
    # Switch notifyTarget to webhook-only without any channel configured -> 409
    settings = ready.client.get("/api/settings").json()
    settings["notifyTarget"] = "webhook"
    payload = {k: settings[k] for k in ("workspace", "timezone", "language", "proxyType", "proxyHost", "proxyPort", "notification", "summaryTime", "retention", "notifyTarget", "notifyChat")}
    assert ready.client.put("/api/settings", json=payload).status_code == 200

    res = ready.client.post("/api/settings/test-notification")
    assert res.status_code == 409
    assert res.json()["code"] == "NOTIFICATION_NOT_CONFIGURED"

    # Add a channel and test dispatch via MockTransport
    created = ready.client.post(
        "/api/webhooks",
        json={"name": "测试通道", "kind": "webhook", "url": "https://example.com/notify", "events": ["run"]},
    ).json()

    received = []
    transport = httpx.MockTransport(lambda req: (received.append(json.loads(req.content)), httpx.Response(200, json={"ok": True}))[1])

    async def send():
        async with httpx.AsyncClient(transport=transport) as client:
            await ready.app.state.runner.send_notification("hello world", title="测试标题", event="run", http_client=client)

    asyncio.run(send())
    assert len(received) == 1
    assert received[0]["text"] == "hello world"
    ch = ready.client.get("/api/webhooks").json()[0]
    assert ch["id"] == created["id"]
    assert ch["lastStatus"] == "sent"


def test_inbound_hook_lifecycle_auth_vars_and_rotation(ready):
    task = create_task(
        ready,
        name="外部通知任务",
        steps=[{"type": "send", "text": "告警：{{vars.title}} - {{vars.detail}}"}],
    )
    res = ready.client.post("/api/hooks", json={"taskId": task["id"], "name": "NAS 触发", "allowOverride": True})
    assert res.status_code == 201, res.text
    hook = res.json()
    token = hook["token"]
    assert token.startswith("shk_")
    # Token is not returned on list
    listed = ready.client.get("/api/hooks").json()
    assert len(listed) == 1 and "token" not in listed[0]

    # Unauthorized request fails
    assert ready.client.post(f"/api/hooks/{hook['id']}/trigger").status_code == 401
    assert ready.client.post(f"/api/hooks/{hook['id']}/trigger", headers={"Authorization": "Bearer wrong"}).status_code == 401

    # Valid trigger with vars (even with cross-site Origin header, no cookies/CSRF needed)
    trig = ready.client.post(
        f"/api/hooks/{hook['id']}/trigger",
        headers={"Authorization": f"Bearer {token}", "Origin": "https://external.example", "Idempotency-Key": "evt-001"},
        json={"vars": {"title": "磁盘告警", "detail": "95%"}},
    )
    assert trig.status_code == 202, trig.text
    run = await_run(ready, trig.json()["id"])
    assert run["source"] == "webhook"
    assert run["status"] == "sent"
    assert "告警：磁盘告警 - 95%" in run["message"]

    # Idempotency deduplicates
    dup = ready.client.post(
        f"/api/hooks/{hook['id']}/trigger",
        headers={"Authorization": f"Bearer {token}", "Idempotency-Key": "evt-001"},
        json={"vars": {"title": "磁盘告警", "detail": "95%"}},
    )
    assert dup.status_code == 202
    assert dup.json()["id"] == run["id"]

    # Text override
    trig2 = ready.client.post(
        f"/api/hooks/{hook['id']}/trigger",
        headers={"Authorization": f"Bearer {token}"},
        json={"text": "直接覆盖的消息内容"},
    )
    assert trig2.status_code == 202
    run2 = await_run(ready, trig2.json()["id"])
    assert run2["message"] == "直接覆盖的消息内容"

    # Disable hook -> 403
    assert ready.client.patch(f"/api/hooks/{hook['id']}", json={"enabled": False}).status_code == 200
    assert ready.client.post(f"/api/hooks/{hook['id']}/trigger", headers={"Authorization": f"Bearer {token}"}).status_code == 403

    # Rotate token invalidates old token
    assert ready.client.patch(f"/api/hooks/{hook['id']}", json={"enabled": True}).status_code == 200
    rot = ready.client.post(f"/api/hooks/{hook['id']}/rotate").json()
    assert rot["token"] != token
    assert ready.client.post(f"/api/hooks/{hook['id']}/trigger", headers={"Authorization": f"Bearer {token}"}).status_code == 401
    ok = ready.client.post(f"/api/hooks/{hook['id']}/trigger", headers={"Authorization": f"Bearer {rot['token']}"})
    assert ok.status_code == 202
    await_run(ready, ok.json()["id"])


def test_watcher_match_message_rules():
    w_any = {"keywords": "开放注册, 限时免费", "matchMode": "any", "excludeWords": "广告", "senderFilter": "", "onlyMedia": False}
    assert match_message(w_any, "某站开放注册啦！") == "开放注册"
    assert match_message(w_any, "广告：开放注册") is None
    assert match_message(w_any, "普通闲聊") is None

    w_all = {"keywords": "PT, 开放", "matchMode": "all", "excludeWords": "", "senderFilter": "@admin", "onlyMedia": False}
    assert match_message(w_all, "PT 站点开放了", sender="@admin") is not None
    assert match_message(w_all, "PT 站点开放了", sender="@guest") is None
    assert match_message(w_all, "PT 站点维护", sender="@admin") is None

    w_regex = {"keywords": r"邀请码[:：]\s*\w+", "matchMode": "regex", "excludeWords": "", "senderFilter": "", "onlyMedia": True}
    assert match_message(w_regex, "邀请码：ABC123", has_media=False) is None
    assert match_message(w_regex, "邀请码：ABC123", has_media=True).startswith("正则:")


def test_watcher_readonly_channel_and_live_hit_flow(ready):
    # Regular task still rejects read-only channel
    bad_task = ready.client.post("/api/tasks", json=task_body(ready.account["id"], target="@readonly_channel"))
    assert bad_task.status_code == 400
    assert bad_task.json()["code"] == "TARGET_READ_ONLY"

    # Watcher accepts read-only channel!
    res = ready.client.post(
        "/api/watchers",
        json={
            "name": "监控只读频道",
            "accountId": ready.account["id"],
            "sources": [{"target": "@readonly_channel"}],
            "keywords": "开放注册, 限时免费",
            "matchMode": "any",
            "excludeWords": "广告",
            "cooldownSeconds": 60,
            "notify": True,
            "forwardTo": "me",
            "enabled": True,
        },
    )
    assert res.status_code == 201, res.text
    watcher = res.json()
    assert watcher["sources"][0]["targetType"] == "channel"
    assert watcher["sources"][0]["targetName"] == "只读频道"
    assert ready.app.state.watcher.status()[ready.account["id"]] == "listening"

    # Simulate incoming Telegram message on that channel
    chat = SimpleNamespace(id=10012345, title="只读频道", username="readonly_channel")
    sender = SimpleNamespace(id=42, username="channel_bot", first_name="Bot", last_name="")
    msg_match = SimpleNamespace(id=501, raw_text="好消息：今天开放注册！", message="好消息：今天开放注册！", out=False, media=None, chat_id=10012345)
    event_match = SimpleNamespace(message=msg_match, chat_id=10012345, chat=chat, sender=sender)

    msg_excluded = SimpleNamespace(id=502, raw_text="广告：开放注册", message="广告：开放注册", out=False, media=None, chat_id=10012345)
    event_excluded = SimpleNamespace(message=msg_excluded, chat_id=10012345, chat=chat, sender=sender)

    async def trigger_events():
        await ready.app.state.watcher.handle_event(ready.account["id"], event_excluded)
        await ready.app.state.watcher.handle_event(ready.account["id"], event_match)
        # Second identical hit within 60s cooldown should be skipped
        await ready.app.state.watcher.handle_event(ready.account["id"], event_match)

    asyncio.run(trigger_events())

    hits = ready.client.get("/api/watchers/hits").json()["items"]
    assert len(hits) == 1
    assert hits[0]["watcherId"] == watcher["id"]
    assert hits[0]["matchedRule"] == "开放注册"
    assert hits[0]["actionStatus"]["notified"] is True
    assert hits[0]["actionStatus"]["forwarded"] is True

    # Outgoing message in own channel should also match (after cooldown), while Shike's own forwarded message should not self-loop
    ready.app.state.watcher.cooldowns.clear()
    msg_self_loop = SimpleNamespace(id=503, raw_text="【拾刻监听 · 频道上新提醒】\n开放注册", message="【拾刻监听 · 频道上新提醒】\n开放注册", out=True, media=None, chat_id=10012345)
    msg_own_channel = SimpleNamespace(id=504, raw_text="自己频道测试：开放注册", message="自己频道测试：开放注册", out=True, media=None, chat_id=10012345)

    async def trigger_own_channel():
        await ready.app.state.watcher.handle_event(ready.account["id"], SimpleNamespace(message=msg_self_loop, chat_id=10012345, chat=chat, sender=sender))
        await ready.app.state.watcher.handle_event(ready.account["id"], SimpleNamespace(message=msg_own_channel, chat_id=10012345, chat=chat, sender=sender))

    asyncio.run(trigger_own_channel())
    hits_after = ready.client.get("/api/watchers/hits").json()["items"]
    assert len(hits_after) == 2
    assert hits_after[0]["text"] == "自己频道测试：开放注册"

    # Removing account pauses watcher & detaches handler
    assert ready.client.delete("/api/accounts/" + ready.account["id"]).status_code == 200
    updated_watchers = ready.client.get("/api/watchers").json()["items"]
    assert updated_watchers[0]["enabled"] is False
    assert ready.account["id"] not in ready.app.state.watcher.handlers


def test_bark_url_normalization():
    from shike.notifications import normalize_bark_url

    assert normalize_bark_url("https://api.day.app/myKey123/title/body") == "https://api.day.app/myKey123"
    assert normalize_bark_url("https://api.day.app/myKey123/这里改成推送内容?sound=bell") == "https://api.day.app/myKey123"
    assert normalize_bark_url("https://api.day.app/myKey123") == "https://api.day.app/myKey123"
    assert normalize_bark_url("https://api.day.app/push") == "https://api.day.app/push"
