const CHANNEL_KINDS = [
  {
    value: "bark",
    label: "Bark（iOS 推送）",
    namePlaceholder: "例如：我的 iPhone Bark",
    urlPlaceholder: "https://api.day.app/你的设备Key",
    urlHint: "直接粘贴 Bark App 里的推送链接即可（拾刻会自动生成通知标题和正文，无需手动拼接内容）。",
    secretLabel: "",
    extra: "group",
  },
  {
    value: "feishu",
    label: "飞书群机器人",
    namePlaceholder: "例如：提醒飞书群",
    urlPlaceholder: "https://open.feishu.cn/open-apis/bot/v2/hook/...",
    urlHint: "在飞书群设置中添加自定义机器人，复制生成的 Webhook 地址。",
    secretLabel: "签名校验密钥",
  },
  {
    value: "dingtalk",
    label: "钉钉群机器人",
    namePlaceholder: "例如：提醒钉钉群",
    urlPlaceholder: "https://oapi.dingtalk.com/robot/send?access_token=...",
    urlHint: "在钉钉群设置中添加自定义机器人，复制生成的 Webhook 地址。",
    secretLabel: "加签 Secret",
  },
  {
    value: "wecom",
    label: "企业微信机器人",
    namePlaceholder: "例如：提醒企微群",
    urlPlaceholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...",
    urlHint: "在企业微信群中添加群机器人，复制生成的 Webhook 地址。",
    secretLabel: "",
  },
  {
    value: "ntfy",
    label: "ntfy",
    namePlaceholder: "例如：我的 ntfy 推送",
    urlPlaceholder: "https://ntfy.sh/你的主题名",
    urlHint: "支持官方 ntfy.sh 或自建 ntfy 服务地址。",
    secretLabel: "访问令牌（Bearer Token）",
    extra: "tags",
  },
  {
    value: "webhook",
    label: "通用 JSON Webhook",
    namePlaceholder: "例如：自建服务回调",
    urlPlaceholder: "https://example.com/hooks/shike",
    urlHint: "以 POST JSON 推送 event、title、text、timestamp、data 字段。",
    secretLabel: "签名密钥 / 访问令牌",
  },
];

const EVENT_LABELS = {
  run: "任务通知",
  summary: "每日摘要",
  watcher: "消息监听",
};

const EVENT_DESCRIPTIONS = {
  run: "定时任务执行失败、异常或完成提醒",
  summary: "每天汇总各任务的执行情况",
  watcher: "消息监听规则命中时即时推送",
};

const MATCH_MODE_LABELS = {
  any: "命中任一关键词",
  all: "包含全部关键词",
  regex: "正则表达式",
};

const WATCHER_PRESETS = [
  {
    label: "频道关键词提醒",
    name: "频道上新/优惠提醒",
    matchMode: "any",
    keywords: "开放注册, 限时免费, 优惠",
    excludeWords: "广告, 推广",
    notify: true,
    forwardTo: "",
    cooldownSeconds: 30,
  },
  {
    label: "监听全部新消息并存收藏夹",
    name: "重要频道同步到收藏夹",
    matchMode: "any",
    keywords: "",
    excludeWords: "",
    notify: false,
    forwardTo: "me",
    cooldownSeconds: 0,
  },
  {
    label: "只监控带图片/文件的消息",
    name: "资源分享监控",
    matchMode: "any",
    keywords: "",
    onlyMedia: true,
    notify: true,
    forwardTo: "me",
    cooldownSeconds: 0,
  },
];

function channelKindLabel(kind) {
  return CHANNEL_KINDS.find((k) => k.value === kind)?.label || kind;
}

function dialogTypeIcon(type) {
  if (type === "channel") return "bell";
  if (type === "group") return "users";
  if (type === "bot") return "bot";
  return "user";
}

function dialogTypeLabel(type) {
  if (type === "channel") return "频道";
  if (type === "group") return "群组";
  if (type === "bot") return "机器人";
  if (type === "self") return "收藏夹";
  return "私聊";
}

function WatchersPage({ store, actions }) {
  const [tab, setTab] = useState("rules");
  const [editing, setEditing] = useState(null);
  const [selectedHit, setSelectedHit] = useState(null);
  const watchers = store.watchers || [];
  const hits = store.watchHits || [];
  const statusMap = store.watcherStatus || {};
  const accounts = store.accounts || [];

  async function toggleWatcher(watcher, enabled) {
    try {
      await api("/watchers/" + watcher.id + "/enabled", {
        method: "PATCH",
        body: { enabled },
      });
      await actions.refresh();
      actions.notify(enabled ? "监听规则已开启" : "监听规则已暂停");
    } catch (e) {
      actions.notify(e.message, "error");
    }
  }

  function removeWatcher(watcher) {
    actions.confirm({
      title: `删除监听规则“${watcher.name}”？`,
      text: "删除后将立即停止匹配新消息，已记录的命中历史会保留。",
      button: "删除规则",
      action: async () => {
        await api("/watchers/" + watcher.id, { method: "DELETE" });
        await actions.refresh();
        actions.notify("监听规则已删除");
      },
    });
  }

  function openNew(preset = null) {
    if (!accounts.length) {
      actions.notify("请先接入一个 Telegram 账号", "error");
      actions.navigate("accounts");
      return;
    }
    const defaultAcc =
      accounts.find((a) => a.status === "connected")?.id || accounts[0].id;
    setEditing({
      name: preset?.name || "",
      accountId: defaultAcc,
      sources: [],
      keywords: preset?.keywords ?? "",
      matchMode: preset?.matchMode || "any",
      excludeWords: preset?.excludeWords ?? "",
      senderFilter: "",
      onlyMedia: !!preset?.onlyMedia,
      cooldownSeconds: preset?.cooldownSeconds ?? 0,
      notify: preset?.notify ?? true,
      forwardTo: preset?.forwardTo ?? "",
      forwardToName: preset?.forwardTo === "me" ? "收藏夹" : "",
      enabled: true,
    });
  }

  return (
    <>
      <PageHeader
        eyebrow="MESSAGE WATCHER"
        title="消息监听"
        description="自动留意指定频道、群组或私聊的新消息，命中关键词后第一时间提醒你或自动转发，无需发言权限。"
      >
        <Button variant="primary" icon="plus" onClick={() => openNew()}>
          新建监听规则
        </Button>
      </PageHeader>

      <div className="ext-guide" aria-label="使用步骤">
        <div className="ext-guide-step">
          <span className="ext-guide-num">1</span>
          <div>
            <strong>选择监听会话</strong>
            <p>支持只读频道、群组和私聊，可以同时选多个来源。</p>
          </div>
        </div>
        <div className="ext-guide-step">
          <span className="ext-guide-num">2</span>
          <div>
            <strong>设定关键词</strong>
            <p>填关心的词（逗号分隔）；留空则监听全部新消息。</p>
          </div>
        </div>
        <div className="ext-guide-step">
          <span className="ext-guide-num">3</span>
          <div>
            <strong>即时收提醒</strong>
            <p>命中后发通知（含外部联动通道），也可自动转发到收藏夹。</p>
          </div>
        </div>
      </div>

      <div className="tabbar" role="tablist" aria-label="消息监听视图">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "rules"}
          className={"tab " + (tab === "rules" ? "active" : "")}
          onClick={() => setTab("rules")}
        >
          监听规则
          <span className="tab-number">{watchers.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "hits"}
          className={"tab " + (tab === "hits" ? "active" : "")}
          onClick={() => setTab("hits")}
        >
          命中记录
          <span className="tab-number">{hits.length}</span>
        </button>
      </div>

      {tab === "rules" && (
        <>
          {!watchers.length ? (
            <Empty
              icon="radar"
              title="还没有监听规则"
              description="选一个你常看的频道或群组，填几个关键词，有新消息时拾刻会立刻提醒你。也可以直接套用下面的常用场景："
              action={
                <div>
                  <Button variant="primary" icon="plus" onClick={() => openNew()}>
                    新建第一条监听规则
                  </Button>
                  <div className="ext-presets">
                    {WATCHER_PRESETS.map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        className="ext-preset-chip"
                        onClick={() => openNew(p)}
                      >
                        <Icon name="plus" size={12} />
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              }
            />
          ) : (
            <div className="card">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>规则名称与监听源</th>
                      <th>匹配条件</th>
                      <th>命中动作</th>
                      <th>状态</th>
                      <th>累计命中</th>
                      <th className="right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {watchers.map((w) => {
                      const acc = accounts.find((a) => a.id === w.accountId);
                      const live = w.enabled
                        ? statusMap[w.accountId] || "listening"
                        : "paused";
                      return (
                        <tr key={w.id}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{w.name}</div>
                            <div className="ext-inline-hint">
                              {acc ? acc.name : "未绑定账号"} ·{" "}
                              {(w.sources || [])
                                .map((s) => s.targetName || s.target)
                                .join("、")}
                            </div>
                          </td>
                          <td>
                            <div>{MATCH_MODE_LABELS[w.matchMode] || w.matchMode}</div>
                            <div className="ext-inline-hint">
                              {w.keywords ? w.keywords : "匹配全部消息"}
                              {w.excludeWords ? ` · 排除：${w.excludeWords}` : ""}
                              {w.onlyMedia ? " · 仅含媒体" : ""}
                            </div>
                          </td>
                          <td>
                            <div className="mini-note">
                              {w.notify && <div>推送通知</div>}
                              {w.forwardTo && (
                                <div>
                                  转发至{" "}
                                  {w.forwardTo === "me"
                                    ? "收藏夹"
                                    : w.forwardToName || w.forwardTo}
                                </div>
                              )}
                              {!w.notify && !w.forwardTo && <div>仅记录历史</div>}
                              {w.cooldownSeconds > 0 && (
                                <div>冷却 {w.cooldownSeconds} 秒</div>
                              )}
                            </div>
                          </td>
                          <td>
                            <span
                              className={
                                "status " +
                                (live === "listening"
                                  ? ""
                                  : live === "paused"
                                    ? "neutral"
                                    : "warn")
                              }
                            >
                              <Icon
                                name={
                                  live === "listening"
                                    ? "check"
                                    : live === "paused"
                                      ? "pause"
                                      : "alert"
                                }
                                size={11}
                              />
                              {live === "listening"
                                ? "监听中"
                                : live === "paused"
                                  ? "已暂停"
                                  : "等待重连"}
                            </span>
                          </td>
                          <td>
                            <div>{w.hitCount || 0} 次</div>
                            {w.lastHitAt && (
                              <div className="ext-inline-hint">
                                {formatAt(w.lastHitAt, true)}
                              </div>
                            )}
                          </td>
                          <td className="right">
                            <div
                              className="row"
                              style={{ justifyContent: "flex-end", gap: 6 }}
                            >
                              <Toggle
                                checked={w.enabled}
                                label={`开关监听规则 ${w.name}`}
                                onChange={(val) => toggleWatcher(w, val)}
                              />
                              <IconButton
                                name="edit"
                                label="编辑规则"
                                onClick={() => setEditing(structuredClone(w))}
                              />
                              <IconButton
                                name="trash"
                                label="删除规则"
                                onClick={() => removeWatcher(w)}
                              />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {tab === "hits" && (
        <>
          {!hits.length ? (
            <Empty
              icon="history"
              title="暂无命中记录"
              description="当监听的频道或群组出现符合条件的新消息时，会实时记录在这里，点击任意一条可查看完整内容。"
            />
          ) : (
            <div className="card">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>时间</th>
                      <th>规则与来源</th>
                      <th>命中条件</th>
                      <th>消息内容</th>
                      <th>动作结果</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hits.map((h) => (
                      <tr
                        key={h.id}
                        style={{ cursor: "pointer" }}
                        onClick={() => setSelectedHit(h)}
                      >
                        <td style={{ whiteSpace: "nowrap" }}>
                          {formatAt(h.at, true)}
                        </td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{h.watcherName}</div>
                          <div className="ext-inline-hint">
                            {h.sourceName} · {h.sender}
                          </div>
                        </td>
                        <td>
                          <span className="status blue">{h.matchedRule}</span>
                        </td>
                        <td style={{ maxWidth: 320 }}>
                          <div
                            style={{
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                            title={h.text}
                          >
                            {h.text}
                          </div>
                        </td>
                        <td>
                          <div className="mini-note">
                            {h.actionStatus?.notified && "已通知 "}
                            {h.actionStatus?.forwarded && "已转发 "}
                            {h.actionStatus?.error && (
                              <span style={{ color: "var(--danger)" }}>
                                {h.actionStatus.error}
                              </span>
                            )}
                            {!h.actionStatus?.notified &&
                              !h.actionStatus?.forwarded &&
                              !h.actionStatus?.error &&
                              "已记录"}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {editing && (
        <WatcherDialog
          initial={editing}
          accounts={accounts}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await actions.refresh();
            actions.notify(editing.id ? "监听规则已更新" : "监听规则已创建并开始监听");
          }}
        />
      )}

      {selectedHit && (
        <Modal
          title={`命中详情 · ${selectedHit.watcherName}`}
          subtitle={`${formatAt(selectedHit.at)} · ${selectedHit.sourceName} · 发送者 ${selectedHit.sender}`}
          onClose={() => setSelectedHit(null)}
        >
          <div className="row wrap mb-24" style={{ gap: 8 }}>
            <span className="status blue">命中：{selectedHit.matchedRule}</span>
            <span className="status neutral mono">{selectedHit.sourceTarget}</span>
          </div>
          <pre className="ext-code-box">{selectedHit.text}</pre>
          {selectedHit.actionStatus?.error && (
            <div className="mt-16">
              <Notice type="error">{selectedHit.actionStatus.error}</Notice>
            </div>
          )}
          <div className="modal-footer">
            <Button variant="primary" onClick={() => setSelectedHit(null)}>
              关闭
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

function normalizeSourceInput(raw) {
  let text = (raw || "").trim();
  if (!text) return "";
  const linkMatch = text.match(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/([a-zA-Z0-9_]{4,32})(?:\/.*|\?.*)?$/i);
  if (linkMatch) return "@" + linkMatch[1];
  if (/^[a-zA-Z][a-zA-Z0-9_]{3,31}$/.test(text) && text.toLowerCase() !== "me") {
    return "@" + text;
  }
  return text;
}

function bareChatId(id) {
  const s = String(id || "").trim();
  if (s.startsWith("-100")) return s.slice(4);
  return s.replace(/^-/, "");
}

function WatcherDialog({ initial, accounts, onClose, onSaved }) {
  const [form, setForm] = useState(initial);
  const [sourceQuery, setSourceQuery] = useState("");
  const [dialogs, setDialogs] = useState([]);
  const [loadingDialogs, setLoadingDialogs] = useState(false);
  const [dialogsError, setDialogsError] = useState("");
  const [resolvingSource, setResolvingSource] = useState(false);
  const [sourceError, setSourceError] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(
    Boolean(
      initial.excludeWords ||
        initial.senderFilter ||
        initial.onlyMedia ||
        (initial.cooldownSeconds && Number(initial.cooldownSeconds) > 0),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  async function loadDialogs(accountId) {
    if (!accountId) return;
    setLoadingDialogs(true);
    setDialogsError("");
    try {
      const list = await api("/accounts/" + accountId + "/dialogs?search=");
      setDialogs(list.filter((d) => d.id !== "me"));
    } catch (e) {
      setDialogsError(e.message);
      setDialogs([]);
    } finally {
      setLoadingDialogs(false);
    }
  }

  useEffect(() => {
    if (form.accountId) {
      loadDialogs(form.accountId);
    }
  }, [form.accountId]);

  const selectedTargets = useMemo(
    () => new Set((form.sources || []).map((s) => (s.target || "").toLowerCase())),
    [form.sources],
  );

  const forwardItems = useMemo(() => {
    const items = [
      {
        value: "",
        label: "不转发",
        description: "仅记录命中并按上方设置推送通知",
        icon: "close",
      },
      {
        value: "me",
        label: "发给自己（收藏夹）",
        description: "Telegram 收藏夹 · 仅你本人可见",
        icon: "book",
      },
      ...dialogs.map((d) => ({
        value: d.id,
        label: d.name,
        description: `${dialogTypeLabel(d.type)} · ${d.id}`,
        icon: dialogTypeIcon(d.type),
      })),
    ];
    const current = (form.forwardTo || "").trim();
    if (current && !items.some((i) => i.value === current)) {
      items.push({
        value: current,
        label: form.forwardToName || current,
        description: current,
        icon: "send",
      });
    }
    return items;
  }, [dialogs, form.forwardTo, form.forwardToName]);

  const filteredDialogs = useMemo(() => {
    const q = sourceQuery.trim().toLowerCase();
    if (!q) return dialogs;
    const normalized = normalizeSourceInput(sourceQuery).toLowerCase();
    const qBare = bareChatId(q);
    return dialogs.filter((d) => {
      const name = (d.name || "").toLowerCase();
      const id = (d.id || "").toLowerCase();
      const sub = (d.sub || "").toLowerCase();
      const chatId = String(d.chatId || "").toLowerCase();
      const dBare = bareChatId(chatId);
      return (
        name.includes(q) ||
        id.includes(q) ||
        sub.includes(q) ||
        (normalized && id.includes(normalized)) ||
        (chatId && chatId.includes(q)) ||
        (qBare.length >= 4 && dBare && dBare.includes(qBare))
      );
    });
  }, [dialogs, sourceQuery]);

  const trimmedQuery = sourceQuery.trim();
  const normalizedQuery = normalizeSourceInput(trimmedQuery);
  const looksLikeAddress =
    /^@[a-zA-Z0-9_]{4,32}$/.test(normalizedQuery) ||
    /^-?\d{5,20}$/.test(normalizedQuery);

  function toggleSource(target, targetName = "", targetType = "channel") {
    const clean = target.trim();
    if (!clean) return;
    setSourceError("");
    if (selectedTargets.has(clean.toLowerCase())) {
      set(
        "sources",
        form.sources.filter((s) => s.target.toLowerCase() !== clean.toLowerCase()),
      );
      return;
    }
    set("sources", [
      ...form.sources,
      { target: clean, targetName: targetName || clean, targetType },
    ]);
  }

  async function addManualSource() {
    const candidate = normalizeSourceInput(sourceQuery);
    if (!candidate) return;
    setSourceError("");
    if (!form.accountId) {
      setSourceError("请先选择监听账号。");
      return;
    }
    const localMatch = dialogs.find((d) => {
      const idLower = (d.id || "").toLowerCase();
      const chatId = String(d.chatId || "");
      return (
        idLower === candidate.toLowerCase() ||
        (chatId && (chatId === candidate || bareChatId(chatId) === bareChatId(candidate)))
      );
    });
    if (localMatch) {
      if (!selectedTargets.has(localMatch.id.toLowerCase())) {
        set("sources", [
          ...form.sources,
          { target: localMatch.id, targetName: localMatch.name, targetType: localMatch.type },
        ]);
      }
      setSourceQuery("");
      return;
    }
    if (!/^@[a-zA-Z0-9_]{4,32}$/.test(candidate) && !/^-?\d{1,20}$/.test(candidate)) {
      setSourceError("请输入有效的 @用户名、t.me/用户名 链接或数字会话 ID。");
      return;
    }
    setResolvingSource(true);
    try {
      const info = await api("/targets/resolve", {
        method: "POST",
        body: {
          accountId: form.accountId,
          target: candidate,
          allowReadonly: true,
        },
      });
      const resolvedTarget = info.target || candidate;
      if (!selectedTargets.has(resolvedTarget.toLowerCase())) {
        set("sources", [
          ...form.sources,
          {
            target: resolvedTarget,
            targetName: info.targetName || resolvedTarget,
            targetType: info.targetType || "channel",
          },
        ]);
      }
      setSourceQuery("");
    } catch (e) {
      setSourceError(e.message || "验证失败，无法找到该会话。");
    } finally {
      setResolvingSource(false);
    }
  }

  function removeSource(target) {
    set(
      "sources",
      form.sources.filter((s) => s.target.toLowerCase() !== target.toLowerCase()),
    );
  }

  async function submit(e) {
    e.preventDefault();
    setError("");
    if (!form.sources.length) {
      setError("请至少勾选或添加一个要监听的频道、群组或私聊。");
      return;
    }
    setBusy(true);
    try {
      const payload = {
        name: form.name.trim(),
        accountId: form.accountId,
        sources: form.sources,
        keywords: form.keywords,
        matchMode: form.matchMode,
        excludeWords: form.excludeWords,
        senderFilter: form.senderFilter,
        onlyMedia: !!form.onlyMedia,
        cooldownSeconds: Number(form.cooldownSeconds) || 0,
        notify: !!form.notify,
        forwardTo: (form.forwardTo || "").trim(),
        forwardToName:
          (form.forwardTo || "").trim() === "me"
            ? "收藏夹"
            : form.forwardToName || "",
        enabled: !!form.enabled,
        ...(form.revision ? { revision: form.revision } : {}),
      };
      await api("/watchers" + (form.id ? "/" + form.id : ""), {
        method: form.id ? "PUT" : "POST",
        body: payload,
      });
      await onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={form.id ? "编辑监听规则" : "新建监听规则"}
      subtitle="选好要留意的会话和关键词，保存后立即生效。"
      onClose={onClose}
      wide
    >
      <form onSubmit={submit}>
        <div className="ext-section-title first">
          <span>1. 基本信息与监听来源</span>
        </div>

        <div className="fields-2">
          <Field id="w-name" label="规则名称">
            <input
              id="w-name"
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="例如：频道限时优惠提醒"
              required
            />
          </Field>
          <Field id="w-account" label="监听账号">
            <SelectControl
              id="w-account"
              value={form.accountId}
              onChange={(e) => set("accountId", e.target.value)}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.status !== "connected" ? "（未就绪）" : ""}
                </option>
              ))}
            </SelectControl>
          </Field>
        </div>

        <div className="field">
          <div className="between" style={{ marginBottom: 8 }}>
            <label htmlFor="w-source-input" style={{ marginBottom: 0 }}>
              监听来源（已选 {form.sources.length} 个
              {dialogs.length > 0 ? ` · 已加载 ${dialogs.length} 个会话` : ""}）
            </label>
            <button
              type="button"
              className="text-btn"
              onClick={() => loadDialogs(form.accountId)}
              disabled={loadingDialogs || !form.accountId}
              style={{ fontSize: 12 }}
            >
              <Icon name="refresh" size={13} />
              {loadingDialogs ? "刷新中…" : "刷新会话列表"}
            </button>
          </div>

          <div className="source-picker">
            <div className="source-tags-box" aria-label="已选监听来源">
              {form.sources.length === 0 ? (
                <span className="source-tags-empty">
                  还没有选择会话，请在下方列表点击勾选，或输入 @用户名 / t.me 链接 / 数字 ID 验证添加
                </span>
              ) : (
                form.sources.map((s) => (
                  <span key={s.target} className="source-tag">
                    <span className="source-tag-name" title={`${s.targetName || s.target} (${s.target})`}>
                      {s.targetName || s.target}
                      {s.targetName && s.targetName !== s.target ? (
                        <span style={{ opacity: 0.72, fontWeight: 400, marginLeft: 4 }}>
                          {s.target}
                        </span>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      className="source-tag-remove"
                      aria-label={`移除 ${s.targetName || s.target}`}
                      onClick={() => removeSource(s.target)}
                    >
                      ×
                    </button>
                  </span>
                ))
              )}
            </div>

            <div className="source-search-bar">
              <input
                id="w-source-input"
                value={sourceQuery}
                onChange={(e) => {
                  setSourceQuery(e.target.value);
                  if (sourceError) setSourceError("");
                }}
                placeholder="按名称、@用户名或数字 ID 搜索，未找到可点右侧验证并添加"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (looksLikeAddress && !resolvingSource) addManualSource();
                  }
                }}
              />
              {trimmedQuery && (
                <Button
                  type="button"
                  onClick={addManualSource}
                  disabled={resolvingSource}
                  title="向 Telegram 验证该会话并添加为监听目标"
                >
                  {resolvingSource ? "验证中…" : "验证并添加"}
                </Button>
              )}
            </div>

            {sourceError && <Notice type="error">{sourceError}</Notice>}
            {dialogsError && <Notice type="error">{dialogsError}</Notice>}

            <div className="source-list" role="listbox" aria-label="会话列表">
              {loadingDialogs ? (
                <div className="source-list-empty">正在读取全部会话…</div>
              ) : filteredDialogs.length === 0 ? (
                <div className="source-list-empty">
                  {trimmedQuery
                    ? `会话列表中没有匹配“${trimmedQuery}”的项目，可直接点右侧“验证并添加”向 Telegram 实时查询`
                    : "暂无会话，可直接输入 @用户名、t.me 链接或数字会话 ID 验证添加"}
                </div>
              ) : (
                filteredDialogs.slice(0, 50).map((d) => {
                  const selected = selectedTargets.has((d.id || "").toLowerCase());
                  return (
                    <button
                      key={d.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={"source-row " + (selected ? "selected" : "")}
                      onClick={() => toggleSource(d.id, d.name, d.type)}
                    >
                      <span className="source-row-main">
                        <span className="source-row-icon">
                          <Icon name={dialogTypeIcon(d.type)} size={15} />
                        </span>
                        <span className="source-row-info">
                          <span className="source-row-name">{d.name}</span>
                          <span className="source-row-sub">
                            {dialogTypeLabel(d.type)} · {d.id}
                            {d.chatId && d.chatId !== d.id ? ` · ${d.chatId}` : ""}
                          </span>
                        </span>
                      </span>
                      <span className="source-row-badge">
                        {selected ? "✓ 已选" : "+ 选择"}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
          <p className="hint">
            支持只读频道、群组和私聊；点击列表中的会话即可快速勾选或取消。
          </p>
        </div>

        <div className="ext-section-title">
          <span>2. 匹配什么消息</span>
        </div>

        <div className="fields-2">
          <Field id="w-mode" label="匹配方式">
            <SelectControl
              id="w-mode"
              value={form.matchMode}
              onChange={(e) => set("matchMode", e.target.value)}
            >
              <option value="any">命中任一关键词（最常用）</option>
              <option value="all">必须同时包含全部关键词</option>
              <option value="regex">正则表达式</option>
            </SelectControl>
          </Field>
          <Field
            id="w-keywords"
            label={form.matchMode === "regex" ? "正则表达式" : "关键词（逗号分隔）"}
            optional={form.matchMode !== "regex"}
            hint={
              form.matchMode === "regex"
                ? "例如：开放注册|限时免费"
                : "留空表示监听所选会话的全部新消息。"
            }
          >
            <input
              id="w-keywords"
              value={form.keywords}
              onChange={(e) => set("keywords", e.target.value)}
              placeholder={
                form.matchMode === "regex"
                  ? "例如：开放注册|邀请码"
                  : "例如：开放注册, 限时免费, 优惠"
              }
            />
          </Field>
        </div>

        <div className="field">
          <button
            type="button"
            className="ext-collapse-btn"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
          >
            <Icon name={showAdvanced ? "down" : "chevron"} size={14} />
            {showAdvanced
              ? "收起高级过滤条件"
              : "展开高级过滤条件（排除词、限定发送者、仅图片/文件、防刷屏冷却）"}
          </button>
        </div>

        {showAdvanced && (
          <div style={{ marginTop: -6, marginBottom: 16 }}>
            <div className="fields-2">
              <Field
                id="w-exclude"
                label="排除词（逗号分隔）"
                optional
                hint="消息包含任一排除词时忽略。"
              >
                <input
                  id="w-exclude"
                  value={form.excludeWords}
                  onChange={(e) => set("excludeWords", e.target.value)}
                  placeholder="例如：广告, 推广"
                />
              </Field>
              <Field
                id="w-sender"
                label="限定发送者"
                optional
                hint="按 @用户名 或名称包含匹配，逗号分隔。"
              >
                <input
                  id="w-sender"
                  value={form.senderFilter}
                  onChange={(e) => set("senderFilter", e.target.value)}
                  placeholder="例如：@admin"
                />
              </Field>
            </div>
            <div className="fields-2">
              <Field
                id="w-cooldown"
                label="防刷屏冷却（秒）"
                optional
                hint="命中后多少秒内不再重复触发，0 表示不限制。"
              >
                <input
                  id="w-cooldown"
                  type="number"
                  min="0"
                  max="86400"
                  value={form.cooldownSeconds}
                  onChange={(e) => set("cooldownSeconds", e.target.value)}
                />
              </Field>
              <div className="field" style={{ paddingTop: 26 }}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!!form.onlyMedia}
                    onChange={(e) => set("onlyMedia", e.target.checked)}
                  />
                  <span>
                    仅匹配含图片/文件的消息
                    <small>纯文字消息将被忽略</small>
                  </span>
                </label>
              </div>
            </div>
          </div>
        )}

        <div className="ext-section-title">
          <span>3. 命中后做什么</span>
        </div>

        <div className="field">
          <div className="ext-check-stack">
            <label className="check">
              <input
                type="checkbox"
                checked={!!form.notify}
                onChange={(e) => set("notify", e.target.checked)}
              />
              <span>
                推送实时通知（推荐开启）
                <small>
                  发送到你的 Telegram 通知目标，并同步推送至「外部联动」里已启用的 Bark / 飞书 / 钉钉等通道。
                </small>
              </span>
            </label>
          </div>
        </div>

        <Field
          id="w-forward"
          label="自动转发到"
          optional
          hint="默认不转发；可从下方列表直接选择收藏夹或最近会话，也可在搜索框输入 @用户名 / 会话 ID。"
        >
          <SearchPicker
            id="w-forward"
            label="自动转发到"
            value={(form.forwardTo || "").trim()}
            items={forwardItems}
            loading={loadingDialogs}
            error={dialogsError}
            allowAddress
            placeholder="搜索会话，或输入 @用户名 / ID"
            description="选择转发目标，或保持不转发"
            onChange={(item) => {
              set("forwardTo", item.value);
              set(
                "forwardToName",
                item.value === ""
                  ? ""
                  : item.value === "me"
                    ? "收藏夹"
                    : item.label,
              );
            }}
          />
        </Field>

        {error && (
          <div className="mt-16">
            <Notice type="error">{error}</Notice>
          </div>
        )}

        <div className="modal-footer">
          <Button type="button" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "正在保存…" : form.id ? "保存规则" : "创建并开始监听"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function IntegrationsPage({ store, actions }) {
  const [tab, setTab] = useState("outbound");
  const [editingChannel, setEditingChannel] = useState(null);
  const [creatingHook, setCreatingHook] = useState(false);
  const [revealedToken, setRevealedToken] = useState(null);
  const [exampleHook, setExampleHook] = useState(null);
  const [testingId, setTestingId] = useState("");
  const webhooks = store.webhooks || [];
  const hooks = store.hooks || [];
  const tasks = store.tasks || [];

  async function testChannel(ch) {
    setTestingId(ch.id);
    try {
      await api("/webhooks/" + ch.id + "/test", { method: "POST" });
      await actions.refresh();
      actions.notify(`已向「${ch.name}」发送测试通知`);
    } catch (e) {
      await actions.refresh().catch(() => {});
      actions.notify(e.message, "error");
    } finally {
      setTestingId("");
    }
  }

  function removeChannel(ch) {
    actions.confirm({
      title: `删除外部通知通道“${ch.name}”？`,
      text: "删除后将不再向该地址推送通知。",
      button: "删除通道",
      action: async () => {
        await api("/webhooks/" + ch.id, { method: "DELETE" });
        await actions.refresh();
        actions.notify("外部通知通道已删除");
      },
    });
  }

  async function toggleHook(hook, enabled) {
    try {
      await api("/hooks/" + hook.id, {
        method: "PATCH",
        body: { enabled },
      });
      await actions.refresh();
      actions.notify(enabled ? "触发器已启用" : "触发器已停用");
    } catch (e) {
      actions.notify(e.message, "error");
    }
  }

  function rotateHook(hook) {
    actions.confirm({
      title: `重置“${hook.name}”的访问令牌？`,
      text: "旧令牌会立即失效，请及时更新外部脚本或快捷指令里的配置。",
      button: "确认重置",
      action: async () => {
        const res = await api("/hooks/" + hook.id + "/rotate", {
          method: "POST",
        });
        await actions.refresh();
        setRevealedToken({
          id: res.id,
          name: res.name,
          token: res.token,
        });
        actions.notify("已生成新令牌");
      },
    });
  }

  function removeHook(hook) {
    actions.confirm({
      title: `删除外部触发器“${hook.name}”？`,
      text: "删除后外部系统将无法再通过该链接触发任务。",
      button: "删除触发器",
      action: async () => {
        await api("/hooks/" + hook.id, { method: "DELETE" });
        await actions.refresh();
        actions.notify("外部触发器已删除");
      },
    });
  }

  function buildCurl(hookId, token = "<你的令牌>") {
    const base = window.location.origin;
    return `curl -X POST "${base}/api/hooks/${hookId}/trigger" \\\n  -H "Authorization: Bearer ${token}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"vars":{"title":"测试"}}'`;
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      actions.notify(label + "已复制");
    } catch {
      actions.notify("复制失败，请手动选中复制", "error");
    }
  }

  function openNewChannel(kind = "bark") {
    setEditingChannel({
      name: "",
      kind,
      url: "",
      secret: "",
      enabled: true,
      events: ["run", "summary", "watcher"],
      group: "拾刻",
      tags: "",
    });
  }

  return (
    <>
      <PageHeader
        eyebrow="EXTERNAL INTEGRATIONS"
        title="外部联动"
        description="让拾刻和你的手机、办公软件、NAS 或脚本打通：既能把提醒推到外部，也能让外部随时触发任务。"
      >
        {tab === "outbound" ? (
          <Button variant="primary" icon="plus" onClick={() => openNewChannel()}>
            添加通知通道
          </Button>
        ) : (
          <Button
            variant="primary"
            icon="plus"
            onClick={() => {
              if (!tasks.length) {
                actions.notify("请先在「我的任务」创建一个任务，再为其配置外部触发器", "error");
                return;
              }
              setCreatingHook(true);
            }}
          >
            创建外部触发器
          </Button>
        )}
      </PageHeader>

      <div className="tabbar" role="tablist" aria-label="外部联动视图">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "outbound"}
          className={"tab " + (tab === "outbound" ? "active" : "")}
          onClick={() => setTab("outbound")}
        >
          通知推送（发往外部）
          <span className="tab-number">{webhooks.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "inbound"}
          className={"tab " + (tab === "inbound" ? "active" : "")}
          onClick={() => setTab("inbound")}
        >
          外部触发（调用拾刻）
          <span className="tab-number">{hooks.length}</span>
        </button>
      </div>

      {tab === "outbound" && (
        <>
          {!webhooks.length ? (
            <Empty
              icon="bell"
              title="还没有配置外部通知通道"
              description="除了 Telegram 自身通知，你还可以把任务结果、每日摘要和消息监听提醒同步推到手机或办公软件。点下面常用通道快速添加："
              action={
                <div>
                  <Button
                    variant="primary"
                    icon="plus"
                    onClick={() => openNewChannel("bark")}
                  >
                    添加通知通道
                  </Button>
                  <div className="ext-presets">
                    {CHANNEL_KINDS.slice(0, 5).map((k) => (
                      <button
                        key={k.value}
                        type="button"
                        className="ext-preset-chip"
                        onClick={() => openNewChannel(k.value)}
                      >
                        <Icon name="plus" size={12} />
                        {k.label}
                      </button>
                    ))}
                  </div>
                </div>
              }
            />
          ) : (
            <div className="card">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>通道名称</th>
                      <th>类型与地址</th>
                      <th>订阅事件</th>
                      <th>最近送达</th>
                      <th className="right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {webhooks.map((ch) => (
                      <tr key={ch.id}>
                        <td>
                          <div style={{ fontWeight: 600 }}>{ch.name}</div>
                          <div className="ext-inline-hint">
                            {ch.enabled ? "已启用" : "已停用"}
                            {ch.hasSecret ? " · 已配置密钥" : ""}
                          </div>
                        </td>
                        <td>
                          <div>{channelKindLabel(ch.kind)}</div>
                          <div className="ext-inline-hint mono">{ch.urlPreview}</div>
                        </td>
                        <td>
                          <div className="mini-note">
                            {(ch.events || [])
                              .map((e) => EVENT_LABELS[e] || e)
                              .join(" / ")}
                          </div>
                        </td>
                        <td>
                          {ch.lastStatus ? (
                            <>
                              <span
                                className={
                                  "status " +
                                  (ch.lastStatus === "sent" ? "" : "danger")
                                }
                              >
                                {ch.lastStatus === "sent" ? "已送达" : "发送失败"}
                              </span>
                              {ch.lastError && (
                                <div className="ext-inline-hint">
                                  {ch.lastError}
                                </div>
                              )}
                            </>
                          ) : (
                            <span className="mini-note">尚未发送（可点右侧测试）</span>
                          )}
                        </td>
                        <td className="right">
                          <div
                            className="row"
                            style={{ justifyContent: "flex-end", gap: 6 }}
                          >
                            <Button
                              disabled={testingId === ch.id}
                              onClick={() => testChannel(ch)}
                            >
                              {testingId === ch.id ? "测试中…" : "发送测试"}
                            </Button>
                            <IconButton
                              name="edit"
                              label="编辑通道"
                              onClick={() =>
                                setEditingChannel({
                                  ...ch,
                                  url: "",
                                  secret: "",
                                })
                              }
                            />
                            <IconButton
                              name="trash"
                              label="删除通道"
                              onClick={() => removeChannel(ch)}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {tab === "inbound" && (
        <>
          <div className="ext-guide" aria-label="入站触发器使用步骤">
            <div className="ext-guide-step">
              <span className="ext-guide-num">1</span>
              <div>
                <strong>选定一个已有任务</strong>
                <p>触发器会复用该任务的账号、目标会话和发送步骤。</p>
              </div>
            </div>
            <div className="ext-guide-step">
              <span className="ext-guide-num">2</span>
              <div>
                <strong>生成专属调用链接与令牌</strong>
                <p>每个触发器拥有独立令牌，随时可停用或重置。</p>
              </div>
            </div>
            <div className="ext-guide-step">
              <span className="ext-guide-num">3</span>
              <div>
                <strong>接入外部工具</strong>
                <p>粘贴到 iOS 快捷指令、NAS、Home Assistant 或脚本即可触发。</p>
              </div>
            </div>
          </div>

          {!hooks.length ? (
            <Empty
              icon="webhook"
              title="还没有外部触发器"
              description="适合在 NAS 下载完成、服务器告警或手机快捷指令里，通过一个 HTTP 请求让拾刻替你发一条 Telegram 消息。"
              action={
                <Button
                  variant="primary"
                  icon="plus"
                  onClick={() => {
                    if (!tasks.length) {
                      actions.notify("请先创建一个任务", "error");
                      return;
                    }
                    setCreatingHook(true);
                  }}
                >
                  创建第一个触发器
                </Button>
              }
            />
          ) : (
            <div className="card">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>触发器名称</th>
                      <th>关联任务</th>
                      <th>令牌前缀</th>
                      <th>调用次数</th>
                      <th className="right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hooks.map((h) => (
                      <tr key={h.id}>
                        <td>
                          <div style={{ fontWeight: 600 }}>{h.name}</div>
                          <div className="ext-inline-hint">
                            {h.allowOverride ? "允许外部动态传参" : "按原任务固定内容执行"}
                          </div>
                        </td>
                        <td>{h.taskName}</td>
                        <td>
                          <code className="mono">{h.tokenPrefix}····</code>
                        </td>
                        <td>
                          <div>{h.triggerCount || 0} 次</div>
                          {h.lastTriggered && (
                            <div className="ext-inline-hint">
                              {formatAt(h.lastTriggered, true)}
                            </div>
                          )}
                        </td>
                        <td className="right">
                          <div
                            className="row"
                            style={{ justifyContent: "flex-end", gap: 6 }}
                          >
                            <Toggle
                              checked={h.enabled}
                              label={`开关触发器 ${h.name}`}
                              onChange={(val) => toggleHook(h, val)}
                            />
                            <Button onClick={() => setExampleHook(h)}>
                              调用方式
                            </Button>
                            <IconButton
                              name="refresh"
                              label="重置令牌"
                              onClick={() => rotateHook(h)}
                            />
                            <IconButton
                              name="trash"
                              label="删除触发器"
                              onClick={() => removeHook(h)}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {editingChannel && (
        <WebhookChannelDialog
          initial={editingChannel}
          onClose={() => setEditingChannel(null)}
          onSaved={async () => {
            setEditingChannel(null);
            await actions.refresh();
            actions.notify(
              editingChannel.id ? "通知通道已更新" : "通知通道已添加，可点「发送测试」验证",
            );
          }}
        />
      )}

      {creatingHook && (
        <InboundHookDialog
          tasks={tasks}
          onClose={() => setCreatingHook(false)}
          onCreated={async (created) => {
            setCreatingHook(false);
            await actions.refresh();
            setRevealedToken({
              id: created.id,
              name: created.name,
              token: created.token,
            });
            actions.notify("外部触发器已创建");
          }}
        />
      )}

      {exampleHook && (
        <Modal
          title={`调用方式 · ${exampleHook.name}`}
          subtitle="把下方 <你的令牌> 替换成创建时保存的访问令牌即可调用。"
          onClose={() => setExampleHook(null)}
          wide
        >
          <pre className="ext-code-box">{buildCurl(exampleHook.id)}</pre>
          <p className="hint mt-8">
            调用时可附带 JSON 参数：传 <code>text</code> 可临时替换发送内容，传{" "}
            <code>vars</code> 可替换消息中的 <code>{"{{vars.键名}}"}</code>。
          </p>
          <div className="modal-footer">
            <Button
              onClick={() => copyText(buildCurl(exampleHook.id), "curl 示例")}
            >
              复制 curl 示例
            </Button>
            <Button variant="primary" onClick={() => setExampleHook(null)}>
              关闭
            </Button>
          </div>
        </Modal>
      )}

      {revealedToken && (
        <Modal
          title={`保存触发器令牌 · ${revealedToken.name}`}
          subtitle="安全起见，令牌仅展示这一次，请立即复制保存。"
          onClose={() => setRevealedToken(null)}
          wide
        >
          <Notice type="info">
            服务端仅保存令牌的哈希值；如果遗忘，后续可点击「重置令牌」重新生成。
          </Notice>
          <div className="mt-16">
            <Field id="hook-token-once" label="访问令牌（Bearer Token）">
              <div className="row" style={{ gap: 8 }}>
                <input
                  id="hook-token-once"
                  readOnly
                  value={revealedToken.token}
                />
                <Button
                  onClick={() => copyText(revealedToken.token, "令牌")}
                >
                  复制令牌
                </Button>
              </div>
            </Field>
            <Field id="hook-curl-once" label="快速测试命令（curl）">
              <textarea
                id="hook-curl-once"
                rows={4}
                readOnly
                value={buildCurl(revealedToken.id, revealedToken.token)}
              />
            </Field>
          </div>
          <div className="modal-footer">
            <Button
              onClick={() =>
                copyText(
                  buildCurl(revealedToken.id, revealedToken.token),
                  "curl 命令",
                )
              }
            >
              复制 curl 命令
            </Button>
            <Button variant="primary" onClick={() => setRevealedToken(null)}>
              我已保存
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

function WebhookChannelDialog({ initial, onClose, onSaved }) {
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const meta =
    CHANNEL_KINDS.find((k) => k.value === form.kind) || CHANNEL_KINDS[0];
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  function toggleEvent(ev) {
    const has = form.events.includes(ev);
    const next = has
      ? form.events.filter((x) => x !== ev)
      : [...form.events, ev];
    if (next.length) set("events", next);
  }

  async function submit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const body = {
        name: form.name.trim(),
        kind: form.kind,
        url: form.url,
        enabled: !!form.enabled,
        events: form.events,
        group: form.group || "",
        tags: form.tags || "",
      };
      if (!form.id) {
        body.secret = form.secret || "";
      } else if (form.secret) {
        body.secret = form.secret;
      }
      await api("/webhooks" + (form.id ? "/" + form.id : ""), {
        method: form.id ? "PUT" : "POST",
        body,
      });
      await onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={form.id ? "编辑外部通知通道" : "添加外部通知通道"}
      subtitle="保存后可在列表中点击「发送测试」立即验证是否能收到推送。"
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <div className="fields-2">
          <Field id="ch-name" label="通道名称">
            <input
              id="ch-name"
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder={meta.namePlaceholder || "例如：我的通知通道"}
              required
            />
          </Field>
          <Field id="ch-kind" label="通道类型">
            <SelectControl
              id="ch-kind"
              value={form.kind}
              onChange={(e) => set("kind", e.target.value)}
            >
              {CHANNEL_KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </SelectControl>
          </Field>
        </div>

        <Field
          id="ch-url"
          label="推送地址 URL"
          hint={
            form.id
              ? `当前：${form.urlPreview}；留空保留原地址。`
              : meta.urlHint
          }
        >
          <input
            id="ch-url"
            value={form.url}
            onChange={(e) => set("url", e.target.value)}
            placeholder={
              form.id ? "留空则保持原地址不变" : meta.urlPlaceholder
            }
            required={!form.id}
            autoComplete="off"
          />
        </Field>

        {meta.secretLabel && (
          <Field
            id="ch-secret"
            label={meta.secretLabel}
            optional
            hint={
              form.id && form.hasSecret
                ? "已配置密钥；留空保留原密钥。"
                : "加密保存在服务端，后续不回显。"
            }
          >
            <input
              id="ch-secret"
              type="password"
              value={form.secret || ""}
              onChange={(e) => set("secret", e.target.value)}
              autoComplete="off"
            />
          </Field>
        )}

        {meta.extra === "group" && (
          <Field id="ch-group" label="Bark 分组名" optional>
            <input
              id="ch-group"
              value={form.group || ""}
              onChange={(e) => set("group", e.target.value)}
              placeholder="拾刻"
            />
          </Field>
        )}

        {meta.extra === "tags" && (
          <Field
            id="ch-tags"
            label="ntfy 标签"
            optional
            hint="逗号分隔，例如：bell,rocket"
          >
            <input
              id="ch-tags"
              value={form.tags || ""}
              onChange={(e) => set("tags", e.target.value)}
              placeholder="bell"
            />
          </Field>
        )}

        <div className="field">
          <label>接收哪些通知</label>
          <div className="ext-check-stack">
            {["run", "summary", "watcher"].map((ev) => (
              <label key={ev} className="check">
                <input
                  type="checkbox"
                  checked={form.events.includes(ev)}
                  onChange={() => toggleEvent(ev)}
                />
                <span>
                  {EVENT_LABELS[ev]}
                  <small>{EVENT_DESCRIPTIONS[ev]}</small>
                </span>
              </label>
            ))}
          </div>
        </div>

        <div className="field">
          <label className="check">
            <input
              type="checkbox"
              checked={!!form.enabled}
              onChange={(e) => set("enabled", e.target.checked)}
            />
            <span>立即启用该通道</span>
          </label>
        </div>

        {error && (
          <div className="mt-16">
            <Notice type="error">{error}</Notice>
          </div>
        )}

        <div className="modal-footer">
          <Button type="button" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "正在保存…" : "保存通道"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function InboundHookDialog({ tasks, onClose, onCreated }) {
  const [taskId, setTaskId] = useState(tasks[0]?.id || "");
  const [name, setName] = useState("");
  const [allowOverride, setAllowOverride] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const created = await api("/hooks", {
        method: "POST",
        body: { taskId, name: name.trim(), allowOverride, enabled: true },
      });
      await onCreated(created);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="创建外部触发器"
      subtitle="创建后会生成专属令牌和 curl 示例，复制到外部工具即可使用。"
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <Field id="h-name" label="触发器名称">
          <input
            id="h-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：NAS 下载完成通知"
            required
          />
        </Field>
        <Field
          id="h-task"
          label="触发哪个任务"
          hint="外部调用时会立即执行这个任务（复用它的账号和目标会话）。"
        >
          <SelectControl
            id="h-task"
            value={taskId}
            onChange={(e) => setTaskId(e.target.value)}
          >
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}（{t.targetName || t.target}）
              </option>
            ))}
          </SelectControl>
        </Field>
        <div className="field">
          <div className="ext-check-stack">
            <label className="check">
              <input
                type="checkbox"
                checked={allowOverride}
                onChange={(e) => setAllowOverride(e.target.checked)}
              />
              <span>
                允许外部传入动态内容
                <small>
                  调用时可在 JSON 中传 text 覆盖首条消息，或传 vars 替换消息里的 {"{{vars.键名}}"}
                </small>
              </span>
            </label>
          </div>
        </div>
        {error && (
          <div className="mt-16">
            <Notice type="error">{error}</Notice>
          </div>
        )}
        <div className="modal-footer">
          <Button type="button" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "正在创建…" : "生成令牌"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
