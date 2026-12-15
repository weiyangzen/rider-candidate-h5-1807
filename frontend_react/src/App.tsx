import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  createBooking,
  createSession,
  fetchMyData,
  fetchStations,
  sendMessage,
  StationItem,
  submitConsent,
  submitDsr,
} from "./api/client";
import {
  ChatBubble,
  clearPersistedState,
  loadPersistedState,
  PersistedH5State,
  savePersistedState,
} from "./store/offlineQueue";

const POLICY_VERSION = "v2026.12";

function getQueryParam(key: string, fallback = ""): string {
  const params = new URLSearchParams(window.location.search);
  return params.get(key) || fallback;
}

export function App(): React.ReactElement {
  const sourceChannel = getQueryParam("source_channel", "direct_qr");
  const qaMode = getQueryParam("qa", "") === "1";
  const qaState = qaMode ? getQueryParam("state", "") : "";

  const [state, setState] = useState<PersistedH5State>(() => {
    const saved = loadPersistedState();
    if (saved && saved.sessionId) return saved;
    return {
      sessionId: "",
      candidateToken: "",
      sourceChannel,
      step: "consent",
      consentVersion: null,
      consentAt: null,
      progress: { done: 0, total: 7 },
      messages: [
        {
          id: "welcome",
          sender: "ai",
          text: "您好，我是骑手招聘助手。请告诉我您的称呼、手机、出生年月、意向城市区域、是否自带电动车以及全职/兼职意愿，我将为您就近推荐站点。",
        },
      ],
      quickReplies: ["我叫陈志强", "咨询健康证与保险政策"],
      pendingQueue: [],
      booking: null,
    };
  });

  const [checkedConsent, setCheckedConsent] = useState(false);
  const [consentError, setConsentError] = useState("");
  const [inputVal, setInputVal] = useState("");
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [busy, setBusy] = useState(false);
  const [voiceHint, setVoiceHint] = useState("");
  const [stations, setStations] = useState<StationItem[]>([]);
  const [selectedSlot, setSelectedSlot] = useState<Record<string, string>>({});
  const [myDataSnapshot, setMyDataSnapshot] = useState<Record<string, unknown> | null>(null);
  const [dsrNotice, setDsrNotice] = useState("");
  const replayingRef = useRef(false);

  useEffect(() => {
    if (state.sessionId) {
      savePersistedState(state);
    }
  }, [state]);

  const dispatchMessage = useCallback(
    async (sid: string, text: string, fromQueue = false) => {
      if (!navigator.onLine) {
        setIsOffline(true);
        setState((prev) => ({
          ...prev,
          messages: fromQueue
            ? prev.messages
            : [...prev.messages, { id: `u_${Date.now()}`, sender: "user", text, pending: true }],
          pendingQueue: fromQueue ? prev.pendingQueue : [...prev.pendingQueue, text],
        }));
        return;
      }

      if (!fromQueue) {
        setState((prev) => ({
          ...prev,
          messages: [...prev.messages, { id: `u_${Date.now()}`, sender: "user", text }],
        }));
      }

      setBusy(true);
      try {
        const res = await sendMessage(sid, text);
        setState((prev) => {
          const updatedMsgs: ChatBubble[] = [
            ...prev.messages.map((m) => (m.pending && m.text === text ? { ...m, pending: false } : m)),
            {
              id: `a_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
              sender: "ai",
              text: res.reply,
              citations: res.citations,
            },
          ];
          const nextStep = res.actions.includes("show_stations") ? "stations" : prev.step;
          return {
            ...prev,
            step: nextStep,
            progress: res.progress,
            messages: updatedMsgs,
            quickReplies: res.quick_replies,
            pendingQueue: prev.pendingQueue.filter((item) => item !== text),
          };
        });
        if (res.actions.includes("show_stations")) {
          const list = await fetchStations("shanghai");
          setStations(list);
        }
      } catch {
        setIsOffline(true);
        setState((prev) => ({
          ...prev,
          pendingQueue: prev.pendingQueue.includes(text) ? prev.pendingQueue : [...prev.pendingQueue, text],
        }));
      } finally {
        setBusy(false);
      }
    },
    []
  );

  useEffect(() => {
    const handleOnline = async () => {
      setIsOffline(false);
      if (replayingRef.current) return;
      if (!state.sessionId || state.pendingQueue.length === 0) return;
      replayingRef.current = true;
      try {
        for (const queued of [...state.pendingQueue]) {
          await dispatchMessage(state.sessionId, queued, true);
        }
      } finally {
        replayingRef.current = false;
      }
    };
    const handleOffline = () => setIsOffline(true);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [dispatchMessage, state.pendingQueue, state.sessionId]);

  const handleStartConsent = async () => {
    if (!checkedConsent) {
      setConsentError("请先勾选同意《求职者个人信息处理告知书》后再开始报名。");
      return;
    }
    setConsentError("");
    setBusy(true);
    try {
      const created = await createSession(sourceChannel, "shanghai");
      const acceptedAt = new Date().toISOString();
      await submitConsent(created.session_id, POLICY_VERSION, acceptedAt);
      setState((prev) => ({
        ...prev,
        sessionId: created.session_id,
        candidateToken: created.candidate_token,
        sourceChannel,
        consentVersion: POLICY_VERSION,
        consentAt: acceptedAt,
        step: "chat",
      }));
    } catch {
      setConsentError("网络暂时不可用，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  const handleSendInput = async () => {
    const trimmed = inputVal.trim();
    if (!trimmed || !state.sessionId) return;
    setInputVal("");
    await dispatchMessage(state.sessionId, trimmed);
  };

  const handleVoiceFallback = () => {
    const SpeechRec =
      (window as unknown as { webkitSpeechRecognition?: new () => { lang: string; start(): void; onresult: ((e: unknown) => void) | null } })
        .webkitSpeechRecognition;
    if (SpeechRec) {
      try {
        const rec = new SpeechRec();
        rec.lang = "zh-CN";
        rec.onresult = (ev: unknown) => {
          const transcript = (ev as { results?: Array<Array<{ transcript?: string }>> })?.results?.[0]?.[0]?.transcript;
          if (transcript) setInputVal(transcript);
        };
        rec.start();
        setVoiceHint("正在聆听语音，说完自动填入输入框...");
        return;
      } catch {
        // Fall through to text fallback notice
      }
    }
    setVoiceHint("当前浏览器未开启语音识别，已自动切换文字输入或下方快捷选项。");
  };

  const handleBookStation = async (st: StationItem) => {
    if (!state.sessionId) return;
    const slot = selectedSlot[st.station_id] || st.slots[0];
    setBusy(true);
    try {
      const bk = await createBooking(state.sessionId, st.station_id, slot);
      setState((prev) => ({
        ...prev,
        step: "result",
        booking: {
          booking_id: bk.booking_id,
          station_name: bk.station_name,
          address: bk.address,
          slot_label: bk.slot_label,
        },
      }));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenPrivacy = async () => {
    setState((prev) => ({ ...prev, step: "privacy" }));
    if (state.sessionId) {
      try {
        const snap = await fetchMyData(state.sessionId);
        setMyDataSnapshot(snap);
      } catch {
        setMyDataSnapshot(null);
      }
    }
  };

  const handleDsrAction = async (rightType: "access" | "correct" | "delete" | "withdraw") => {
    if (!state.sessionId) return;
    setBusy(true);
    try {
      const res = await submitDsr(state.sessionId, rightType, `candidate_action_${rightType}`);
      if (rightType === "access") {
        const snap = await fetchMyData(state.sessionId);
        setMyDataSnapshot(snap);
        setDsrNotice("已加载您当前的全部脱敏报名记录。");
      } else if (rightType === "correct") {
        setDsrNotice(`更正申请已受理（工单号 ${res.request_id}），您可返回对话直接重新发送正确信息。`);
      } else {
        clearPersistedState();
        setMyDataSnapshot(null);
        setCheckedConsent(false);
        setDsrNotice("已撤回同意并清空本机缓存与服务端会话记录。");
        setState({
          sessionId: "",
          candidateToken: "",
          sourceChannel,
          step: "consent",
          consentVersion: null,
          consentAt: null,
          progress: { done: 0, total: 7 },
          messages: [
            {
              id: "welcome_reset",
              sender: "ai",
              text: "您好，我是骑手招聘助手。请告诉我您的称呼、手机、出生年月、意向城市区域、是否自带电动车以及全职/兼职意愿。",
            },
          ],
          quickReplies: ["我叫陈志强", "咨询健康证与保险政策"],
          pendingQueue: [],
          booking: null,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleHandoffClick = async () => {
    if (state.sessionId && state.step === "chat") {
      await dispatchMessage(state.sessionId, "请帮我转人工招聘专员");
    } else {
      setState((prev) => ({ ...prev, step: "refused" }));
    }
  };

  return (
    <div className="h5-shell" data-channel={sourceChannel} data-qa-state={qaState || "live"}>
      {/* Persistent concise AI disclosure strip visible on every screen (AC 2) */}
      <header className="ai-strip" role="banner" data-testid="ai-disclosure-banner">
        <span className="ai-strip-text">
          <span className="ai-dot" aria-hidden="true" />
          <span>本服务由 AI 提供 · 可随时转人工</span>
        </span>
        <button type="button" className="handoff-link" onClick={handleHandoffClick}>
          转人工
        </button>
      </header>

      {isOffline && (
        <div className="offline-banner" role="status" data-testid="offline-banner">
          网络已断开，您的报名进度已安全暂存本地，恢复联网后自动续传（待同步 {state.pendingQueue.length} 条）。
        </div>
      )}

      <main className="page-body">
        {state.step === "consent" && (
          <section className="card" aria-label="报名告知同意">
            <h1 className="page-title">骑手入职自助报名</h1>
            <p className="page-sub">预计 1 分钟完成 7 项基础登记并就近预约站点面试。</p>

            <ul className="policy-list">
              <li>仅收集称呼、手机、出生年月、意向城市区域、自带车与工作意愿 7 项必要信息。</li>
              <li>手机号全程加密脱敏存储，初筛阶段绝不索要身份证号、银行卡或人脸照片。</li>
              <li>您可随时在“我的信息”中查询、更正、删除数据或一键撤回同意。</li>
            </ul>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={checkedConsent}
                onChange={(e) => {
                  setCheckedConsent(e.target.checked);
                  if (e.target.checked) setConsentError("");
                }}
                data-testid="consent-checkbox"
              />
              <span>
                我已阅读并同意《求职者个人信息处理告知书》（{POLICY_VERSION}）
              </span>
            </label>

            {consentError && (
              <div className="error-box" role="alert" data-testid="consent-error">
                {consentError}
              </div>
            )}
            {dsrNotice && (
              <div className="citation-card" role="status" data-testid="dsr-notice">
                {dsrNotice}
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginTop: "12px" }}>
              <button
                type="button"
                className="btn-primary"
                onClick={handleStartConsent}
                disabled={busy}
                data-testid="btn-start-apply"
              >
                开始报名
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setState((prev) => ({ ...prev, step: "refused" }))}
                data-testid="btn-refuse-consent"
              >
                暂不同意，电话咨询人工
              </button>
            </div>
          </section>
        )}

        {state.step === "refused" && (
          <section className="card" aria-label="人工电话咨询" data-testid="refusal-phone-view">
            <h1 className="page-title">人工电话报名通道</h1>
            <p className="page-sub">您无需提交任何线上信息，可直接拨打官方招聘专线咨询站点岗位。</p>
            <div className="citation-card" style={{ marginTop: "12px", fontSize: "1rem", fontWeight: 700 }}>
              招聘专线：400-800-1807（09:00 - 21:00）
            </div>
            <div style={{ marginTop: "14px" }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setState((prev) => ({ ...prev, step: prev.sessionId ? "chat" : "consent" }))}
              >
                返回上一步
              </button>
            </div>
          </section>
        )}

        {state.step === "chat" && (
          <>
            <section className="card" style={{ padding: "12px 14px" }}>
              <div className="progress-head">
                <span>报名信息进度</span>
                <strong data-testid="progress-text">
                  {state.progress.done} / {state.progress.total}
                </strong>
              </div>
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{ width: `${Math.round((state.progress.done / state.progress.total) * 100)}%` }}
                />
              </div>
            </section>

            <section className="chat-feed" aria-label="对话记录">
              {state.messages.map((m) => (
                <div key={m.id} className={`bubble ${m.sender === "ai" ? "bubble-ai" : "bubble-user"}`}>
                  <div>{m.text}</div>
                  {m.pending && (
                    <div style={{ fontSize: "0.75rem", opacity: 0.85, marginTop: "4px" }}>待联网同步</div>
                  )}
                  {m.citations && m.citations.length > 0 && (
                    <div className="citation-card" data-testid="policy-citation-card">
                      政策出处：《{m.citations[0].doc_name}》（{m.citations[0].version}）
                    </div>
                  )}
                </div>
              ))}
            </section>

            {state.quickReplies.length > 0 && (
              <div className="chip-row" aria-label="快捷选项">
                {state.quickReplies.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    className="chip-btn"
                    onClick={() => {
                      if (chip === "查看推荐站点") {
                        fetchStations("shanghai").then((list) => {
                          setStations(list);
                          setState((prev) => ({ ...prev, step: "stations" }));
                        });
                      } else {
                        dispatchMessage(state.sessionId, chip);
                      }
                    }}
                  >
                    {chip}
                  </button>
                ))}
              </div>
            )}

            {voiceHint && <div className="page-sub">{voiceHint}</div>}

            <div className="composer">
              <button
                type="button"
                className="composer-btn"
                onClick={handleVoiceFallback}
                aria-label="语音输入"
                data-testid="btn-voice"
              >
                语音
              </button>
              <input
                type="text"
                value={inputVal}
                placeholder="输入姓名、手机号、意向区域或政策问题"
                onChange={(e) => setInputVal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleSendInput();
                }}
                data-testid="chat-input"
              />
              <button
                type="button"
                className="composer-btn composer-send"
                onClick={handleSendInput}
                disabled={busy}
                data-testid="btn-send"
              >
                发送
              </button>
            </div>

            <button type="button" className="btn-secondary" onClick={handleOpenPrivacy} data-testid="btn-open-privacy">
              我的信息与隐私权利
            </button>
          </>
        )}

        {state.step === "stations" && (
          <section style={{ display: "flex", flexDirection: "column", gap: "12px" }} data-testid="station-list-view">
            <div className="card">
              <h1 className="page-title">为您推荐附近站点</h1>
              <p className="page-sub">请选择方便前往的面试站点与时段。</p>
            </div>
            {stations.map((st) => (
              <div key={st.station_id} className="card station-card">
                <div className="station-meta">
                  <strong>{st.name}</strong>
                  <span className="quota-pill">余位 {st.open_quota}</span>
                </div>
                <div className="page-sub">{st.address}</div>
                <div className="chip-row">
                  {st.slots.map((sl) => {
                    const active = (selectedSlot[st.station_id] || st.slots[0]) === sl;
                    return (
                      <button
                        key={sl}
                        type="button"
                        className="chip-btn"
                        style={active ? { background: "#0f766e", color: "#ffffff", borderColor: "#0f766e" } : undefined}
                        onClick={() => setSelectedSlot((prev) => ({ ...prev, [st.station_id]: sl }))}
                      >
                        {sl}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => handleBookStation(st)}
                  disabled={busy}
                  data-testid={`btn-book-${st.station_id}`}
                >
                  确认预约面试
                </button>
              </div>
            ))}
          </section>
        )}

        {state.step === "result" && state.booking && (
          <section className="card" data-testid="booking-result-view">
            <h1 className="page-title">面试预约已确认</h1>
            <p className="page-sub">请按约定时间携带本人有效身份证件前往站点签到。</p>
            <div style={{ marginTop: "12px" }}>
              <div className="kv-row">
                <span className="kv-label">预约单号</span>
                <span className="kv-val">{state.booking.booking_id}</span>
              </div>
              <div className="kv-row">
                <span className="kv-label">面试站点</span>
                <span className="kv-val">{state.booking.station_name}</span>
              </div>
              <div className="kv-row">
                <span className="kv-label">站点地址</span>
                <span className="kv-val">{state.booking.address}</span>
              </div>
              <div className="kv-row">
                <span className="kv-label">预约时段</span>
                <span className="kv-val">{state.booking.slot_label}</span>
              </div>
            </div>
            <div style={{ marginTop: "14px" }}>
              <button type="button" className="btn-secondary" onClick={handleOpenPrivacy} data-testid="btn-result-privacy">
                管理我的个人信息（查询 / 更正 / 删除 / 撤回）
              </button>
            </div>
          </section>
        )}

        {state.step === "privacy" && (
          <section className="card" data-testid="privacy-center-view">
            <h1 className="page-title">个人信息自助管理</h1>
            <p className="page-sub">您享有查询、更正、删除及撤回同意四项完整权利。</p>

            {myDataSnapshot && (
              <pre
                style={{
                  background: "#f3f4f6",
                  padding: "10px",
                  borderRadius: "8px",
                  fontSize: "0.75rem",
                  overflowX: "auto",
                  margin: "12px 0",
                }}
                data-testid="my-data-json"
              >
                {JSON.stringify(myDataSnapshot, null, 2)}
              </pre>
            )}

            {dsrNotice && <div className="citation-card">{dsrNotice}</div>}

            <div className="rights-grid" style={{ marginTop: "12px" }}>
              <button type="button" className="btn-secondary" onClick={() => handleDsrAction("access")} data-testid="btn-dsr-access">
                查询信息
              </button>
              <button type="button" className="btn-secondary" onClick={() => handleDsrAction("correct")} data-testid="btn-dsr-correct">
                申请更正
              </button>
              <button type="button" className="btn-danger" onClick={() => handleDsrAction("delete")} data-testid="btn-dsr-delete">
                删除信息
              </button>
              <button type="button" className="btn-danger" onClick={() => handleDsrAction("withdraw")} data-testid="btn-dsr-withdraw">
                撤回同意
              </button>
            </div>

            <div style={{ marginTop: "12px" }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setState((prev) => ({ ...prev, step: prev.booking ? "result" : "chat" }))}
              >
                返回报名页
              </button>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
