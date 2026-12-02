from __future__ import annotations

import asyncio
import contextlib
import logging
import re
import time

from telethon import events

from .database import Database
from .telegram import TelegramService, telegram_error


logger = logging.getLogger("shike.watcher")


def _split_words(raw: str) -> list[str]:
    return [v.strip() for v in raw.replace("，", ",").replace("\n", ",").split(",") if v.strip()]


def match_message(watcher: dict, text: str, sender: str = "", has_media: bool = False) -> str | None:
    """Return matched rule summary if message matches watcher, else None."""
    if watcher.get("onlyMedia") and not has_media:
        return None
    senders = _split_words(watcher.get("senderFilter", ""))
    if senders:
        sender_lower = (sender or "").lower()
        if not any(s.lower() in sender_lower for s in senders):
            return None
    excludes = _split_words(watcher.get("excludeWords", ""))
    if excludes and any(word in text for word in excludes):
        return None
    mode = watcher.get("matchMode", "any")
    raw_keywords = watcher.get("keywords", "").strip()
    if mode == "regex":
        if not raw_keywords:
            return None
        try:
            m = re.search(raw_keywords, text)
        except re.error:
            return None
        return f"正则:{m.group(0)[:40]}" if m else None
    keywords = _split_words(raw_keywords)
    if not keywords:
        return "全部消息"
    if mode == "all":
        if all(word in text for word in keywords):
            return "全部匹配:" + ",".join(keywords[:3])
        return None
    matched = next((word for word in keywords if word in text), None)
    return matched


def _source_matches(source_target: str, chat_id: int | None, chat_username: str | None) -> bool:
    t = source_target.strip().lower()
    if t.startswith("@") and chat_username:
        return t[1:] == chat_username.lower()
    if chat_id is not None and t.lstrip("-").isdigit():
        # Compare both exact ID and bare channel/supergroup ID (without -100 prefix).
        cid = str(chat_id)
        if t == cid:
            return True
        bare_t = t[4:] if t.startswith("-100") else t.lstrip("-")
        bare_c = cid[4:] if cid.startswith("-100") else cid.lstrip("-")
        return bare_t == bare_c
    return False


class WatcherManager:
    def __init__(self, db: Database, telegram: TelegramService, runner, clock=time.time):
        self.db = db
        self.telegram = telegram
        self.runner = runner
        self.clock = clock
        self.stopping = False
        self.handlers: dict[str, tuple[object, object, object]] = {}  # account_id -> (client, handler, builder)
        self.states: dict[str, str] = {}  # account_id -> listening / error / idle
        self.cooldowns: dict[str, float] = {}  # watcher_id -> last_hit_epoch
        self.resolved_ids: dict[tuple[str, str], int] = {}  # (account_id, target.lower()) -> chat_id
        self.tasks: set[asyncio.Task] = set()
        self.sync_lock = asyncio.Lock()

    def status(self) -> dict[str, str]:
        return dict(self.states)

    def _active_accounts(self) -> dict[str, list[dict]]:
        grouped: dict[str, list[dict]] = {}
        for watcher in self.db.watchers():
            if watcher["enabled"] and watcher.get("accountId"):
                grouped.setdefault(watcher["accountId"], []).append(watcher)
        return grouped

    async def sync(self) -> None:
        if self.stopping:
            return
        async with self.sync_lock:
            grouped = self._active_accounts()
            needed = set(grouped.keys())
            self.telegram.pinned_accounts = set(needed)

            # Detach handlers for accounts no longer needing watchers.
            for account_id in list(self.handlers.keys()):
                if account_id not in needed:
                    self._detach(account_id)
                    self.states.pop(account_id, None)

            # Attach / verify handlers for accounts with enabled watchers.
            for account_id in needed:
                try:
                    account = self.db.account(account_id)
                except Exception:
                    self._detach(account_id)
                    self.states[account_id] = "error"
                    continue
                if account["status"] == "invalid":
                    self._detach(account_id)
                    self.states[account_id] = "invalid"
                    continue
                existing = self.handlers.get(account_id)
                current_client = self.telegram.clients.get(account_id)
                if existing and existing[0] is current_client and current_client is not None and current_client.is_connected():
                    await self._warm_sources(account_id, current_client, grouped[account_id])
                    self.states[account_id] = "listening"
                    continue
                self._detach(account_id)
                try:
                    async with self.telegram.account_client(account_id) as client:
                        builder = events.NewMessage()

                        async def on_message(event, _aid=account_id):
                            task = asyncio.create_task(self.handle_event(_aid, event))
                            self.tasks.add(task)
                            task.add_done_callback(self.tasks.discard)

                        client.add_event_handler(on_message, builder)
                        self.handlers[account_id] = (client, on_message, builder)
                        await self._warm_sources(account_id, client, grouped[account_id])
                        self.states[account_id] = "listening"
                except Exception as exc:
                    err = telegram_error(exc)
                    logger.warning("监听账号 %s 连接未就绪：%s", account_id, err.code)
                    self.states[account_id] = "error"

    async def _warm_sources(self, account_id: str, client, watchers: list[dict]) -> None:
        if not hasattr(client, "get_entity"):
            return
        targets = {
            src["target"].strip()
            for w in watchers
            for src in w.get("sources", [])
            if src.get("target")
        }
        missing = [t for t in targets if (account_id, t.lower()) not in self.resolved_ids]
        if not missing:
            return
        dialogs_loaded = False
        for target in missing:
            key = (account_id, target.lower())
            lookup = int(target) if target.lstrip("-").isdigit() else target
            try:
                entity = await asyncio.wait_for(client.get_entity(lookup), 15)
            except Exception:
                if not dialogs_loaded and hasattr(client, "iter_dialogs"):
                    dialogs_loaded = True
                    with contextlib.suppress(Exception):
                        async for _ in client.iter_dialogs(limit=None):
                            pass
                    try:
                        entity = await asyncio.wait_for(client.get_entity(lookup), 15)
                    except Exception:
                        continue
                else:
                    continue
            eid = getattr(entity, "id", None)
            if eid is not None:
                self.resolved_ids[key] = int(eid)

    def _detach(self, account_id: str) -> None:
        entry = self.handlers.pop(account_id, None)
        if entry:
            client, handler, builder = entry
            with contextlib.suppress(Exception):
                client.remove_event_handler(handler, builder)

    async def handle_event(self, account_id: str, event) -> None:
        if self.stopping:
            return
        msg = getattr(event, "message", None)
        if msg is None:
            return
        text = getattr(msg, "raw_text", None) or getattr(msg, "message", "") or ""
        if getattr(msg, "out", False) and (
            text.startswith("【拾刻监听 ·")
            or text.startswith("拾刻监听 ·")
            or text.startswith("拾刻 ·")
        ):
            return
        has_media = bool(getattr(msg, "media", None))
        chat_id = getattr(event, "chat_id", None) or getattr(msg, "chat_id", None)
        chat = getattr(event, "chat", None)
        if chat is None and hasattr(event, "get_chat"):
            with contextlib.suppress(Exception):
                chat = await event.get_chat()
        chat_username = getattr(chat, "username", None)
        chat_title = getattr(chat, "title", None) or (f"@{chat_username}" if chat_username else str(chat_id or ""))

        sender_obj = getattr(event, "sender", None)
        if sender_obj is None and hasattr(event, "get_sender"):
            with contextlib.suppress(Exception):
                sender_obj = await event.get_sender()
        sender_username = getattr(sender_obj, "username", None)
        sender_name = " ".join(filter(None, [getattr(sender_obj, "first_name", ""), getattr(sender_obj, "last_name", "")]))
        sender_id = getattr(sender_obj, "id", None) or getattr(msg, "sender_id", None)
        sender_label = (f"@{sender_username}" if sender_username else sender_name or str(sender_id or "未知发送者")).strip()
        sender_match_str = " ".join(filter(None, [sender_label, sender_name, f"@{sender_username}" if sender_username else "", str(sender_id or "")]))

        now = self.clock()
        watchers = [w for w in self.db.watchers() if w["enabled"] and w.get("accountId") == account_id]
        for watcher in watchers:
            matched_source = None
            for src in watcher.get("sources", []):
                target_str = src["target"]
                cached_id = self.resolved_ids.get((account_id, target_str.strip().lower()))
                if _source_matches(target_str, chat_id, chat_username) or (
                    cached_id is not None and _source_matches(str(cached_id), chat_id, None)
                ):
                    matched_source = src
                    break
            if not matched_source:
                continue
            matched_rule = match_message(watcher, text, sender=sender_match_str, has_media=has_media)
            if matched_rule is None:
                continue
            cooldown = watcher.get("cooldownSeconds", 0)
            if cooldown > 0 and now - self.cooldowns.get(watcher["id"], 0) < cooldown:
                continue
            self.cooldowns[watcher["id"]] = now

            source_name = matched_source.get("targetName") or chat_title or matched_source["target"]
            preview_text = text or "[媒体/非文本消息]"
            action_status = {"notified": False, "forwarded": False, "error": ""}

            if watcher.get("forwardTo"):
                try:
                    fwd_text = f"【拾刻监听 · {watcher['name']}】\n来源：{source_name}\n发送者：{sender_label}\n命中：{matched_rule}\n\n{preview_text}"
                    await self.telegram.forward_or_send(
                        account_id,
                        watcher["forwardTo"],
                        fwd_text,
                        from_peer=chat or chat_id,
                        message_id=getattr(msg, "id", None),
                    )
                    action_status["forwarded"] = True
                except Exception as exc:
                    action_status["error"] = telegram_error(exc).message

            if watcher.get("notify"):
                try:
                    body = f"来源：{source_name}（{matched_source['target']}）\n发送者：{sender_label}\n命中规则：{matched_rule}\n\n{preview_text}"
                    await self.runner.send_notification(
                        body,
                        account_id=account_id,
                        title=f"拾刻监听 · {watcher['name']}",
                        event="watcher",
                        data={
                            "watcherId": watcher["id"],
                            "watcherName": watcher["name"],
                            "source": matched_source["target"],
                            "sourceName": source_name,
                            "sender": sender_label,
                            "matchedRule": matched_rule,
                            "messageId": getattr(msg, "id", None),
                        },
                    )
                    action_status["notified"] = True
                except Exception as exc:
                    err_msg = exc.message if hasattr(exc, "message") else "通知发送失败"
                    action_status["error"] = (action_status["error"] + "；" + err_msg).strip("；")

            self.db.record_watch_hit(
                watcher_id=watcher["id"],
                watcher_name=watcher["name"],
                account_id=account_id,
                source_target=matched_source["target"],
                source_name=source_name,
                sender=sender_label,
                message_id=getattr(msg, "id", None),
                text=preview_text,
                has_media=has_media,
                matched_rule=matched_rule,
                action_status=action_status,
            )

    async def loop(self, interval: float = 15.0) -> None:
        while not self.stopping:
            try:
                await self.sync()
            except asyncio.CancelledError:
                break
            except Exception:
                logger.error("监听连接巡检异常，将在下一周期重试。")
            await asyncio.sleep(interval)

    async def stop(self) -> None:
        self.stopping = True
        for account_id in list(self.handlers.keys()):
            self._detach(account_id)
        self.telegram.pinned_accounts.clear()
        tasks = list(self.tasks)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self.tasks.clear()
