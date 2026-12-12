import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import { copyText } from "./clipboard";
import type { PDFDocumentProxy } from "./pdf";
import { getAiHistory, saveAiHistory } from "./recent";
import { ocrSession } from "./lib/ocr";
import { AGY_URL, CLAUDE_CODE_URL, PROVIDERS, favoritesKey, parseFavorites, savedGeminiMode, savedProvider, saveAiPreference, signInChatGPT, subscribeAiPreferences, USAGE_URL } from "./ai";
import { Modal } from "./Dialogs";
import { readSetting } from "./preferences";

const AiMarkdown = lazy(() => import("./AiMarkdown").then((module) => ({ default: module.AiMarkdown })));

export interface AiContext {
  text: string;
  page: number;
}

interface Message extends AiMessage {
  context?: AiContext;
  error?: { message: string; code?: string; link?: string };
}

const MAX_DOC_CHARS = 400_000;
const CLAUDE_MODELS = [
  { id: "", name: "Default model" },
  { id: "sonnet", name: "Sonnet" },
  { id: "opus", name: "Opus" },
  { id: "haiku", name: "Haiku" },
];

// ── Document text ───────────────────────────────────────────────────────────────────────
export type DocText = { text: string; truncated: boolean; recognized: boolean };
// Keyed by the OCR version too: pages of a scan gain text while it is being recognized.
const textCache = new WeakMap<PDFDocumentProxy, { version: number; text: Promise<DocText> }>();

export function documentText(pdf: PDFDocumentProxy) {
  const session = ocrSession(pdf);
  const version = session?.version ?? 0;
  const hit = textCache.get(pdf);
  if (hit?.version === version) return hit.text;
  const text = (async () => {
    let text = "";
    let truncated = false;
    for (let n = 1; n <= pdf.numPages; n++) {
      const content = await (await pdf.getPage(n)).getTextContent();
      const page = content.items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "")).join("")
        .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
      const block = `[Page ${n}]\n${page}\n\n`;
      if (text.length + block.length > MAX_DOC_CHARS) {
        truncated = true;
        break;
      }
      text += block;
    }
    // OCR can finish while extraction is awaiting a page; use the final state for the safety caveat.
    const recognized = !!session && (session.embedded.size > 0 || [...session.pages.values()].some((items) => items.length));
    return { text, truncated, recognized };
  })();
  textCache.set(pdf, { version, text });
  return text;
}

// ── Panel ─────────────────────────────────────────────────────────────────────────────────
// Keep partial replies and provider errors when the panel closes. Protected documents are session-only.
const conversations = new Map<string, { messages: Message[]; generation: number; persist: boolean }>();
let lastChatClear = 0;
export function forgetClearedChats(generation: number) {
  lastChatClear = Math.max(lastChatClear, generation);
  for (const [id, chat] of conversations) {
    if (chat.persist && chat.generation < generation) conversations.delete(id);
  }
}

function rememberChat(id: string, persist: boolean, messages: Message[], generation: number) {
  if (!persist || generation >= lastChatClear) conversations.set(id, { messages, generation, persist });
}

function CopyResponse({ text }: { text: string }) {
  const [label, setLabel] = useState("Copy response");
  useEffect(() => {
    if (label === "Copy response") return;
    const timer = window.setTimeout(() => setLabel("Copy response"), 2200);
    return () => window.clearTimeout(timer);
  }, [label]);

  return (
    <button className="link small copy-response" title="Copy response as Markdown"
      onClick={async () => setLabel(await copyText(text) ? "Copied" : "Copy failed")}>
      <Icon name={label === "Copied" ? "check" : "copy"} size={13} />
      <span aria-live="polite">{label}</span>
    </button>
  );
}

// Failed and empty answers aren't kept.
const storedMessages = (messages: Message[]) =>
  messages.filter((m) => !m.error && m.content).map(({ role, content, context }) => ({ role, content, ...(context ? { context } : {}) }));

function NewConversationDialog({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  return <div onMouseDownCapture={event => {
    // The backdrop closes on mousedown; its default action must not blur the restored button.
    if (event.target === event.currentTarget.querySelector(".modal-backdrop")) event.preventDefault();
  }} onKeyDown={event => {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); onCancel(); }
    if (event.key !== "Tab") return;
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>("button");
    const first = buttons[0], last = buttons[buttons.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }}>
    <Modal title="Start a new conversation?" onClose={onCancel}>
      <div className="password-form">
        <p>The current conversation for this document will be deleted. This cannot be undone.</p>
        <div className="form-actions">
          <button className="btn ghost" autoFocus onClick={onCancel}>Cancel</button>
          <button className="btn primary" onClick={onConfirm}>Delete conversation</button>
        </div>
      </div>
    </Modal>
  </div>;
}

interface Props {
  pdf: PDFDocumentProxy;
  /** Lets the person drag a box on the page; the picture (or null) comes back. */
  onCapture: (done: (image: string | null) => void) => void;
  docId: string;
  /** Save the conversation with the document (off for password-protected documents). */
  persist: boolean;
  docName: string;
  context: AiContext | null;
  onClearContext: () => void;
  onGoToPage: (n: number) => void;
  onSettings: () => void;
  onClose: () => void;
}

export function AiPanel({ pdf, docId, persist, docName, context, onClearContext, onGoToPage, onSettings, onCapture, onClose }: Props) {
  const ai = window.folioDesktop?.ai;
  const [status, setStatus] = useState<AiStatus | null>(null);
  const provider = useSyncExternalStore(subscribeAiPreferences, savedProvider);
  const geminiMode = useSyncExternalStore(subscribeAiPreferences, savedGeminiMode);
  const askProvider = provider === "gemini" && geminiMode === "agy" ? "agy" : provider;
  const keyRevision = useSyncExternalStore(subscribeAiPreferences, () => readSetting("folio:ai-key-revision"));
  const [models, setModels] = useState<{ id: string; name: string }[]>([]);
  const agyModels = useMemo(() => [{ id: "", name: "Default model" }, ...(status?.agy?.models ?? [])], [status?.agy?.models]);
  const modelKey = `folio:ai-model:${askProvider}`;
  const savedModel = useSyncExternalStore(subscribeAiPreferences, () => readSetting(modelKey) ?? "");
  const model = askProvider === "chatgpt" && models.length && !models.some(m => m.id === savedModel) ? models[0].id
    : askProvider === "agy" && savedModel && !agyModels.some(m => m.id === savedModel) ? "" : savedModel;
  const [messages, setMessages] = useState<Message[]>(() => conversations.get(docId)?.messages ?? []);
  const [shot, setShot] = useState<string | null>(null);
  const canShoot = askProvider === "gemini" || askProvider === "openrouter" || askProvider === "custom";
  const favoritesRaw = useSyncExternalStore(subscribeAiPreferences, () => readSetting(favoritesKey(askProvider)) ?? "");
  const favorites = useMemo(() => parseFavorites(favoritesRaw), [favoritesRaw]);
  const [retry, setRetry] = useState<{ turn: Message; model: string } | null>(null);
  // One list for every provider's models: the models added in Settings, plus the fixed lists of ChatGPT, Claude and Antigravity.
  const listSnapshot = useSyncExternalStore(subscribeAiPreferences, () => ["chatgpt", "claude", "agy", "gemini", "openrouter", "custom"]
    .map((p) => `${readSetting(`folio:ai-model:${p}`) ?? ""}\u0002${readSetting(favoritesKey(p)) ?? ""}`).join("\u0001"));
  const modelGroups = useMemo(() => {
    const added = (p: string) => [...new Set([readSetting(`folio:ai-model:${p}`) ?? "", ...parseFavorites(readSetting(favoritesKey(p)))].filter(Boolean))]
      .map((id) => ({ id, name: id }));
    const groups: { provider: keyof typeof PROVIDERS; label: string; items: { id: string; name: string }[] }[] = [
      { provider: "chatgpt", label: "ChatGPT", items: models.length ? models : added("chatgpt") },
      { provider: "claude", label: "Claude", items: CLAUDE_MODELS },
      { provider: "gemini", label: geminiMode === "agy" ? "Gemini (Antigravity)" : "Gemini", items: geminiMode === "agy" ? agyModels : added("gemini") },
      { provider: "openrouter", label: "OpenRouter", items: added("openrouter") },
      { provider: "custom", label: "Custom endpoint", items: added("custom") },
    ];
    for (const group of groups) {
      if (group.provider === provider && model && !group.items.some((item) => item.id === model)) group.items = [...group.items, { id: model, name: model }];
      if (!group.items.length) group.items = [{ id: "", name: "Set up…" }];
    }
    return groups;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listSnapshot, models, agyModels, geminiMode, provider, model]);
  const chooseModel = (value: string) => {
    const at = value.indexOf("|");
    const next = value.slice(0, at), id = value.slice(at + 1);
    saveAiPreference("folio:ai-provider", next);
    saveAiPreference(`folio:ai-model:${next === "gemini" && geminiMode === "agy" ? "agy" : next}`, id);
  };
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [confirmNew, setConfirmNew] = useState(false);
  const busyRef = useRef<string | null>(null);
  const preparing = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const newConversationRef = useRef<HTMLButtonElement>(null);
  const cancelNew = () => { setConfirmNew(false); newConversationRef.current?.focus(); };

  // The panel is mounted per document (keyed by docId in App), so this conversation always belongs to docId.
  const [generation, setGeneration] = useState<number | null>(() => conversations.get(docId)?.generation ?? (persist ? null : 0));
  const loaded = generation !== null;
  useEffect(() => {
    if (loaded) return;
    let cancelled = false;
    void getAiHistory(docId).then(({ messages, generation }) => {
      if (cancelled) return;
      setMessages(messages);
      setGeneration(generation);
    });
    return () => { cancelled = true; };
  }, [docId, loaded]);
  useEffect(() => {
    if (generation === null) return;
    rememberChat(docId, persist, messages, generation);
    // Save once an answer has finished (not on every streamed word).
    if (persist && !busy) void saveAiHistory(docId, storedMessages(messages), generation);
  }, [docId, messages, busy, generation, persist]);
  useEffect(() => {
    let current = true;
    void ai?.status().then(value => { if (current) setStatus(value); }).catch(() => { if (current) setSetupError("Couldn't check AI connections."); });
    return () => { current = false; };
  }, [ai, keyRevision]);
  useEffect(() => { if (context) inputRef.current?.focus(); }, [context]);

  // ChatGPT's model list depends on the signed-in account.
  const chatgptConnected = !!status?.chatgpt.connected;
  useEffect(() => {
    setSetupError(null);
    if (!ai || provider !== "chatgpt" || !chatgptConnected) return;
    let current = true;
    void ai.chatgptModels().then((result) => {
      if (!current) return;
      if (!result.ok) {
        if (result.code === "signed_out") void ai.status().then(setStatus);
        setSetupError(result.error ?? null);
        return;
      }
      setModels(result.models ?? []);
    });
    return () => { current = false; };
  }, [ai, provider, chatgptConnected]);

  // Stream answers into the last assistant message.
  useEffect(() => {
    if (!ai) return;
    return ai.onEvent((event) => {
      if (event.id !== busyRef.current) return;
      setMessages((list) => {
        const next = list.slice();
        const last = next[next.length - 1];
        if (!last || last.role !== "assistant") return list;
        if (event.type === "delta") next[next.length - 1] = { ...last, content: last.content + (event.text ?? "") };
        if (event.type === "error") next[next.length - 1] = { ...last, error: { message: event.message ?? "Something went wrong.", code: event.code, link: event.link } };
        return next;
      });
      if (event.type !== "delta") {
        busyRef.current = null;
        setBusy(null);
        if (event.code === "signed_out") void ai.status().then(setStatus);
      }
    });
  }, [ai]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const connected = {
    chatgpt: chatgptConnected,
    claude: !!status?.claude.installed && status.claude.loggedIn,
    agy: !!status?.agy?.installed && !!status.agy.loggedIn,
    gemini: !!status?.gemini?.configured && !!model,
    openrouter: !!status?.openrouter?.configured && !!model,
    custom: !!status?.custom?.configured && !!model,
  };
  const ready = loaded && connected[askProvider];

  // Closing the panel, entering focus mode, or opening another document ends an answer in progress the way Stop does.
  // Otherwise it keeps running unseen, holds one of the two answers allowed at a time, and comes back never finishing.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  useEffect(() => () => {
    preparing.current = null;
    const id = busyRef.current;
    if (!id) return;
    busyRef.current = null;
    void ai?.cancel(id);
    const list = messagesRef.current;
    const last = list[list.length - 1];
    const kept = last?.role === "assistant" && !last.content && !last.error ? list.slice(0, -1) : list;
    if (generation !== null) {
      rememberChat(docId, persist, kept, generation);
      if (persist) void saveAiHistory(docId, storedMessages(kept), generation);
    }
  }, [ai, docId, persist, generation]);
  const stop = () => {
    if (!busy) return;
    if (preparing.current !== busy) { void ai?.cancel(busy); return; }
    preparing.current = null;
    busyRef.current = null;
    setBusy(null);
    setMessages(list => list.slice(0, -1));
  };

  const send = useCallback(async (question: string, redo?: Message) => {
    if (!ai || !question.trim() || busyRef.current || !ready) return;
    const sentContext = redo ? redo.context : context;
    const sentImages = redo ? redo.images : shot ? [shot] : undefined;
    const turn: Message = { role: "user", content: question.trim(), ...(sentContext ? { context: sentContext } : {}), ...(sentImages?.length ? { images: sentImages } : {}) };
    const history = [...messages.filter((m) => !m.error && m.content), turn];
    const id = crypto.randomUUID();
    preparing.current = id;
    busyRef.current = id;
    setBusy(id);
    setMessages([...messages, turn, { role: "assistant", content: "" }]);
    setInput("");
    if (!redo) { onClearContext(); setShot(null); }
    try {
      const session = ocrSession(pdf);
      const doc = (askProvider === "gemini" || askProvider === "openrouter" || askProvider === "custom") && sentContext
        ? { text: "", truncated: true, recognized: !!session && (session.embedded.has(sentContext.page) || !!session.pages.get(sentContext.page)?.length) }
        : await documentText(pdf);
      if (preparing.current !== id) return;
      preparing.current = null;
      await ai.ask({ id, provider: askProvider, model, document: { name: docName, ...doc },
        messages: history.map(({ role, content, context, images }, index) => ({ role, content, ...(context ? { context } : {}),
          ...(index === history.length - 1 && images?.length ? { images } : {}) })) });
    } catch {
      if (busyRef.current !== id) return;
      preparing.current = null;
      busyRef.current = null;
      setBusy(null);
      setMessages((list) => {
        const next = list.slice();
        next[next.length - 1] = { role: "assistant", content: "", error: { message: "Folio couldn't send that question." } };
        return next;
      });
    }
  }, [ai, pdf, context, shot, messages, askProvider, model, docName, onClearContext, ready]);

  // When an answer stops because a model's limit ran out, this moves to the next model on the quick list and asks again.
  const nextModel = useMemo(() => {
    const others = favorites.filter((id) => id !== model);
    const at = favorites.indexOf(model);
    return at >= 0 ? favorites[at + 1] ?? others[0] : others[0];
  }, [favorites, model]);
  const tryNextModel = () => {
    const last = messages[messages.length - 2];
    if (!nextModel || last?.role !== "user") return;
    setMessages(messages.slice(0, -2));
    setRetry({ turn: last, model: nextModel });
    saveAiPreference(modelKey, nextModel);
  };
  useEffect(() => {
    if (!retry || model !== retry.model || busyRef.current || !ready) return;
    const { turn } = retry;
    setRetry(null);
    void send(turn.content, turn);
  }, [retry, model, ready, send]);
  const toggleFavorite = () => {
    if (!model) return;
    saveAiPreference(favoritesKey(askProvider), JSON.stringify(favorites.includes(model) ? favorites.filter((id) => id !== model) : [...favorites, model].slice(-12)));
  };
  const takeShot = () => onCapture((image) => { if (image) setShot(image); inputRef.current?.focus(); });
  const submit = () => { void send(input.trim() || (shot ? "Explain this screenshot." : "")); };

  const signIn = async () => {
    if (!ai) return;
    setSigningIn(true);
    setSetupError(null);
    const result = await signInChatGPT(ai);
    setSigningIn(false);
    setSetupError(result.error);
    setStatus(result.status);
  };

  const placeholder = !ready ? "Connect an AI provider to ask questions"
    : context ? "Ask about the selected passage…" : "Ask about this document…";

  return (
    <aside className="ai-panel" aria-label="Ask AI">
      <header className="ai-head">
        <div className="ai-title"><Icon name="sparkle" size={16} /> Ask AI</div>
        {ai && <select className="ai-provider" aria-label="Model" title={model || PROVIDERS[provider]} value={`${provider}|${model}`} disabled={!!busy}
          onChange={event => chooseModel(event.target.value)}>
          {modelGroups.map((group) => <optgroup key={group.provider} label={group.label}>
            {group.items.map((item) => <option key={`${group.provider}|${item.id}`} value={`${group.provider}|${item.id}`}>{item.name || "Default model"}</option>)}
          </optgroup>)}
        </select>}
        <div className="ai-head-actions">
          <button ref={newConversationRef} className="pill-btn" title="New conversation" aria-label="New conversation" disabled={!messages.length || !!busy} onClick={() => setConfirmNew(true)}>
            <Icon name="plus" size={15} />
          </button>
          <button className="pill-btn" title="Close" aria-label="Close Ask AI" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </div>
      </header>

      <div className="ai-body" ref={listRef}>
        {!ai ? (
          <div className="ai-card"><p>Ask AI is available in the Folio desktop app.</p></div>
        ) : !status ? (
          <p className="ai-checking">Checking connections…</p>
        ) : provider === "chatgpt" && !chatgptConnected ? (
          <div className="ai-card">
            <h3>Use your ChatGPT plan</h3>
            <p>Sign in with ChatGPT to ask questions using your existing ChatGPT plan (Go, Plus, or Pro). No API key needed.</p>
            {/* Stays clickable while waiting: a closed browser tab is opened again. */}
            <button className="btn primary chatgpt-btn" onClick={signIn}>
              {signingIn ? "Open the sign-in page again" : "Continue with ChatGPT"}
            </button>
            {signingIn && <p className="fine">Finish signing in in your browser, then come back here.</p>}
            <p className="fine">When you ask, Folio sends your question and the document's text to OpenAI. Nothing is sent otherwise.</p>
          </div>
        ) : provider === "claude" && !(status.claude.installed && status.claude.loggedIn) ? (
          <div className="ai-card">
            <h3>Use your Claude subscription</h3>
            {!status.claude.installed ? (
              <p>Folio uses Claude Code, Anthropic's official app, signed in with your own Claude Pro or Max account. Install Claude Code, sign in once, then check again.</p>
            ) : (
              <p>Claude Code is installed but not signed in. Open a terminal, run <code>claude</code>, and sign in with your Claude account.</p>
            )}
            <div className="ai-card-actions">
              {!status.claude.installed && <a className="btn ghost" href={CLAUDE_CODE_URL} target="_blank" rel="noreferrer">Get Claude Code</a>}
              <button className="btn primary" onClick={async () => setStatus({ ...status, claude: await ai.recheckClaude() })}>Check again</button>
            </div>
            <p className="fine">Folio never sees your Claude password or tokens. When you ask, it sends your question and the document's text to Anthropic through Claude Code.</p>
          </div>
        ) : askProvider === "agy" && !connected.agy ? (
          <div className="ai-card">
            <h3>Use your Antigravity subscription</h3>
            {!status.agy?.installed ? (
              <p>Folio uses the Antigravity CLI (<code>agy</code>), signed in with your Google AI or Antigravity subscription. Install it, sign in once, then check again.</p>
            ) : (
              <p>Antigravity CLI is installed but not signed in. Open a terminal, run <code>agy</code>, and sign in with your Google account.</p>
            )}
            <div className="ai-card-actions">
              {!status.agy?.installed && <a className="btn ghost" href={AGY_URL} target="_blank" rel="noreferrer">Get Antigravity</a>}
              <button className="btn primary" onClick={async () => setStatus({ ...status, agy: await ai.recheckAgy() })}>Check again</button>
            </div>
            <button className="link small" onClick={() => { saveAiPreference("folio:ai-gemini-mode", "api"); onSettings(); }}>Or use a Gemini API key</button>
            <p className="fine">Folio never sees your Google password or tokens. When you ask, it sends your question and the document's text through the Antigravity CLI with tools blocked.</p>
          </div>
        ) : askProvider === "gemini" && !connected.gemini ? (
          <div className="ai-card">
            <h3>Connect Gemini API</h3>
            <p>{status.gemini?.configured ? "Choose a model for your questions." : "Use your own Gemini API key and choose a model in Settings."}</p>
            <div className="ai-card-actions">
              <button className="btn primary" onClick={onSettings}>Open Ask AI settings</button>
            </div>
            <button className="link small" onClick={() => saveAiPreference("folio:ai-gemini-mode", "agy")}>Or use your Antigravity subscription</button>
          </div>
        ) : provider === "openrouter" && !connected.openrouter ? (
          <div className="ai-card">
            <h3>Connect OpenRouter</h3>
            <p>{status.openrouter?.configured ? "Choose a model for your questions." : "Use your own API key and choose a model in Settings."}</p>
            <button className="btn primary" onClick={onSettings}>Open Ask AI settings</button>
          </div>
        ) : provider === "custom" && !connected.custom ? (
          <div className="ai-card">
            <h3>Connect an endpoint</h3>
            <p>{status.custom?.configured ? "Choose a model for your questions." : "Enter your server's address, an optional key, and a model in Settings."}</p>
            <button className="btn primary" onClick={onSettings}>Open Ask AI settings</button>
          </div>
        ) : (
          <>
            {provider === "chatgpt" && !status.chatgpt.welcomeSeen && (
              <div className="ai-card ai-welcome">
                <p><strong>You're connected{status.chatgpt.email ? ` as ${status.chatgpt.email}` : ""}.</strong> Questions you ask in Folio use your ChatGPT plan. You can manage usage in ChatGPT settings.</p>
                <div className="ai-card-actions">
                  <a className="btn ghost" href={USAGE_URL} target="_blank" rel="noreferrer">Manage usage</a>
                  <button className="btn primary" onClick={async () => { await ai.chatgptWelcomeSeen(); setStatus(await ai.status()); }}>Got it</button>
                </div>
              </div>
            )}
            {messages.length === 0 && (
              <div className="ai-empty">
                <p>Ask anything about <strong>{docName.replace(/\.pdf$/i, "")}</strong>, or select text in the document and choose <em>Ask AI</em>.</p>
                <div className="suggestions">
                  {(context ? ["Explain this in simple terms", "Why does this matter?", "Summarize this passage"]
                    : ["Summarize this document", "What are the key takeaways?", "What questions does this leave open?"]).map((q) => (
                    <button key={q} className="suggestion" onClick={() => void send(q)}>{q}</button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className={`msg ${m.role}`}>
                {m.role === "user" ? (
                  <>
                    {m.context && <blockquote>p. {m.context.page}: {m.context.text.length > 220 ? m.context.text.slice(0, 220) + "…" : m.context.text}</blockquote>}
                    {m.images?.map((src, k) => <img key={k} className="msg-shot" src={src} alt="Screenshot you sent" />)}
                    <p>{m.content}</p>
                  </>
                ) : m.error ? (
                  <div className="msg-error">
                    <p>{m.error.message}</p>
                    {m.error.code === "usage_limit" && provider === "chatgpt" && (
                      <a className="btn primary" href={m.error.link || USAGE_URL} target="_blank" rel="noreferrer">Manage usage</a>
                    )}
                    {m.error.code === "signed_out" && provider === "chatgpt" && (
                      <button className="btn primary" onClick={signIn}>Continue with ChatGPT</button>
                    )}
                    {i === messages.length - 1 && !busy && canShoot && (m.error.code === "rate_limit" || /rate.?limit|quota|exhaust|insufficient|credits/i.test(m.error.message)) && (
                      nextModel
                        ? <button className="btn primary" onClick={tryNextModel} title={nextModel}>Try next model</button>
                        : <p className="fine">Tip: tap ☆ beside the model name below to keep backup models here, then switch when a limit runs out.</p>
                    )}
                  </div>
                ) : m.content ? (
                  <>
                    <Suspense fallback={<p style={{ whiteSpace: "pre-wrap" }}>{m.content}</p>}>
                      <AiMarkdown text={m.content} onPage={onGoToPage} />
                    </Suspense>
                    {(!busy || i < messages.length - 1) && <CopyResponse text={m.content} />}
                  </>
                ) : (
                  <div className="typing" aria-label="Thinking"><span /><span /><span /></div>
                )}
              </div>
            ))}
          </>
        )}
        {setupError && <div className="msg-error"><p>{setupError}</p></div>}
      </div>

      <footer className="ai-foot">
        {context && (
          <div className="context-chip">
            <span>p. {context.page}: “{context.text.length > 90 ? context.text.slice(0, 90) + "…" : context.text}”</span>
            <button onClick={onClearContext} aria-label="Ask about the whole document instead" title="Ask about the whole document instead">
              <Icon name="close" size={12} />
            </button>
          </div>
        )}
        {shot && (
          <div className="shot-chip">
            <img src={shot} alt="Screenshot to send" />
            <button type="button" onClick={() => setShot(null)} aria-label="Remove screenshot" title="Remove screenshot"><Icon name="close" size={12} /></button>
          </div>
        )}
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <textarea
            ref={inputRef}
            value={input}
            rows={2}
            disabled={!ready}
            placeholder={shot ? "Ask about the screenshot…" : placeholder}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />
          {canShoot && !busy && (
            <button type="button" className="shot-btn" onClick={takeShot} disabled={!ready} title="Capture part of the page and send it as a picture" aria-label="Screenshot">
              <Icon name="camera" size={16} />
            </button>
          )}
          {busy ? (
            <button type="button" className="send-btn" onClick={stop} title="Stop" aria-label="Stop">
              <Icon name="stop" size={15} />
            </button>
          ) : (
            <button type="submit" className="send-btn" disabled={!ready || (!input.trim() && !shot)} title="Send (Enter)" aria-label="Send">
              <Icon name="send" size={16} />
            </button>
          )}
        </form>
        {ready && (
          <div className="ai-meta">
            {canShoot && (
              <>
                <button type="button" className="model-star" aria-pressed={favorites.includes(model)} onClick={toggleFavorite}
                  title={favorites.includes(model) ? "Remove this model from the list" : "Add this model to the list"}>{favorites.includes(model) ? "★" : "☆"}</button>
                <button type="button" className="link small" onClick={onSettings} title="Add another model in Settings">Add model…</button>
              </>
            )}
            {askProvider === "chatgpt" ? (
              <span>Using ChatGPT plan · <a href={USAGE_URL} target="_blank" rel="noreferrer">Manage usage</a></span>
            ) : askProvider === "agy" ? <span>Using Antigravity</span> : askProvider === "gemini" ? <span>Billed by Google</span> : askProvider === "openrouter" ? <span>Billed by OpenRouter</span> : askProvider === "custom" ? (
              <span title={status?.custom.baseUrl}>Sent to {status?.custom.configured ? new URL(status.custom.baseUrl).host : "your endpoint"}</span>
            ) : (
              <span>{status?.claude.subscription ? "Using your Claude subscription via Claude Code" : "Using Claude Code"}</span>
            )}
          </div>
        )}
      </footer>
      {confirmNew && createPortal(<NewConversationDialog onCancel={cancelNew} onConfirm={() => {
        setConfirmNew(false);
        setMessages([]);
        inputRef.current?.focus();
      }} />, document.body)}
    </aside>
  );
}
