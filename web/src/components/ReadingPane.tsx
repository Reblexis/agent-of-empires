import { ArrowUp, ChevronRight, Plus } from "lucide-react";
import {
  Children,
  isValidElement,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

import { getSessionReading, submitSessionMessage, type ReadingMessage } from "../lib/api";
import { fuzzyFilter, useFilesIndex } from "./acp/useFilesIndex";
import { imagesOf, usePastedImages, withImagePaths } from "../lib/usePastedImages";
import { PastedImageChips } from "./PastedImageChips";
import { readingBoxOf, type ReadingBox } from "../lib/readingBox";

const POLL_MS = 3000;
/** Messages shown at first, and how many more each scroll to the top loads. */
const PAGE = 60;
/** Within this many pixels of the top, earlier messages load. */
const NEAR_TOP_PX = 200;

const BOX_CLASS: Record<ReadingBox, string> = {
  answer: "border-status-error/60 bg-status-error/10",
  info: "border-status-running/50 bg-status-running/10",
  done: "border-surface-700 bg-surface-800/60",
};

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

/** A reply's closing box is a card in its state's color; any other quote stays a quote. */
export function Quote({ children }: { children?: ReactNode }) {
  const box = readingBoxOf(textOf(Children.toArray(children)));
  if (!box)
    return <blockquote className="border-l-2 border-surface-700 pl-3 text-text-secondary">{children}</blockquote>;
  return (
    <blockquote
      data-testid="reading-box"
      data-box={box}
      className={`my-3 rounded-lg border px-3 py-2 ${BOX_CLASS[box]}`}
    >
      {children}
    </blockquote>
  );
}

const MD_COMPONENTS = {
  blockquote: Quote,
  a: ({ href, children }: { href?: string; children?: ReactNode }) => (
    <a href={href} target="_blank" rel="noopener noreferrer" className="break-words text-status-unread underline">
      {children}
    </a>
  ),
  pre: ({ children }: { children?: ReactNode }) => (
    <pre className="my-2 overflow-x-auto rounded-md bg-surface-950 p-2 text-[13px]">{children}</pre>
  ),
  table: ({ children }: { children?: ReactNode }) => (
    <div className="my-2 overflow-x-auto">
      <table className="text-[14px]">{children}</table>
    </div>
  ),
};

function MessageView({ message }: { message: ReadingMessage }) {
  if (message.role === "user") {
    return (
      <div
        data-testid="reading-user"
        className="ml-auto max-w-[80%] max-[660px]:max-w-[94%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg border border-surface-700/40 bg-surface-800 px-[15px] py-[11px]"
      >
        {message.text}
      </div>
    );
  }
  return (
    <div data-testid="reading-assistant" className="acp-markdown acp-markdown-body break-words leading-relaxed">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={MD_COMPONENTS}>
        {message.text}
      </ReactMarkdown>
    </div>
  );
}

function FileMatches({
  sessionId,
  query,
  insert,
}: {
  sessionId: string;
  query: string;
  insert: (file: string) => void;
}) {
  const { files, loading, error } = useFilesIndex(sessionId);
  const matches = fuzzyFilter(
    files.map((label) => ({ label })),
    query,
    12,
  );
  if (loading || error || !matches.length) return null;
  return (
    <div className="absolute bottom-full left-0 right-0 mb-2 z-30 max-h-52 overflow-y-auto rounded-lg border border-surface-700 bg-surface-850 shadow-xl">
      {matches.map(({ label }) => (
        <button
          type="button"
          className="block w-full truncate px-3 py-2 text-left text-xs hover:bg-surface-800"
          key={label}
          onClick={() => insert(label)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function savedText(key: string) {
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

interface Pending {
  text: string;
  status: string;
  after: number;
}

export function ReadingPane({
  sessionId,
  active,
  onShowTerminal,
  onUnavailable,
  readOnly,
  waiting,
  tool,
}: {
  sessionId: string;
  active: boolean;
  onShowTerminal: () => void;
  onUnavailable: () => void;
  readOnly?: boolean;
  waiting?: boolean;
  tool?: string;
}) {
  const attempt = useRef<{ text: string; id: string; after: number } | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [revision, refresh] = useState(0);
  const [messages, setMessages] = useState<ReadingMessage[] | null>(null);
  const draftKey = "aoe.chat." + sessionId;
  const [draft, setDraft] = useState(() => savedText(draftKey));
  const recall = useRef<{ prompts: string[]; index: number; original: string } | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const mention = /(?:^|\s)@([^\s@]*)$/.exec(draft)?.[1];
  const edit = useCallback(
    (text: string) => {
      recall.current = null;
      setDraft(text);
      try {
        if (text) sessionStorage.setItem(draftKey, text);
        else sessionStorage.removeItem(draftKey);
      } catch {
        /* Storage can be disabled. */
      }
    },
    [draftKey],
  );
  const [busy, setBusy] = useState<"send" | null>(null);
  const pasted = usePastedImages(sessionId);
  const [error, setError] = useState<string | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pinnedRef = useRef(true);
  const [count, setCount] = useState(PAGE);
  const [more, setMore] = useState(false);
  // Distance from the bottom to keep while earlier messages are put above what is on screen.
  const keepFromBottomRef = useRef<number | null>(null);
  const unavailableRef = useRef(onUnavailable);
  useEffect(() => {
    unavailableRef.current = onUnavailable;
  }, [onUnavailable]);

  const confirmAttempt = useEffectEvent((rows: ReadingMessage[]) => {
    const current = attempt.current;
    if (!current || !error || busy || pasted.uploading) return;
    if (!rows.some((row, i) => row.role === "user" && (row.offset ?? i) > current.after && row.text === current.text))
      return;
    attempt.current = null;
    setError(null);
    if (withImagePaths(draft, pasted.images) === current.text) {
      edit("");
      pasted.clear();
    }
  });

  useEffect(() => {
    if (!active) return;
    const load = async (signal: AbortSignal) => {
      const reading = await getSessionReading(sessionId, signal, count);
      if (signal?.aborted) return;
      if (!reading?.available || !reading.messages?.length) return unavailableRef.current();
      const rows = reading.messages;
      confirmAttempt(rows);
      setMore(reading.more === true && rows.length < 2000);
      setMessages((prev) => (JSON.stringify(prev) === JSON.stringify(rows) ? prev : rows));
      setPending((previous) => {
        if (!previous.length) return previous;
        const remaining = previous.map((item) => ({ ...item }));
        rows.forEach((row, index) => {
          if (row.role !== "user") return;
          const i = remaining.findIndex((item) => (row.offset ?? index) > item.after && item.text === row.text);
          if (i < 0) return;
          remaining.splice(i, 1);
          // A refresh must not count this same transcript entry a second time.
          for (const item of remaining) {
            if (item.text === row.text) item.after = Math.max(item.after, row.offset ?? index);
          }
        });
        return remaining;
      });
    };
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await load(controller.signal);
      if (!controller.signal.aborted) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, 0);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [active, sessionId, count, revision]);

  // Follow the conversation while the reader is at its end; leave them alone once they scroll up.
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el || !active) return;
    const keep = keepFromBottomRef.current;
    if (keep != null && messages && messages.length > 0) {
      keepFromBottomRef.current = null;
      el.scrollTop = el.scrollHeight - keep;
    } else if (pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [messages, active, pending]);

  // Scrolled to the top with earlier messages left: load them above, keeping what is on screen in place.
  const loadEarlier = (el: HTMLDivElement) => {
    if (!more || keepFromBottomRef.current != null || el.scrollTop > NEAR_TOP_PX) return;
    keepFromBottomRef.current = el.scrollHeight - el.scrollTop;
    setCount((c) => c + PAGE);
  };

  const blocked = readOnly || waiting || draft.trimStart().startsWith("/");
  const send = async () => {
    const text = withImagePaths(draft, pasted.images);
    if (!text || busy || pasted.uploading || blocked || !active) return;
    const after = messages?.at(-1)?.offset ?? (messages?.length ?? 0) - 1;
    if (attempt.current?.text !== text) {
      const nonce = crypto.getRandomValues(new Uint32Array(4)).join("-");
      attempt.current = { text, after, id: "aoe-chat-" + nonce };
    }
    setBusy("send");
    setError(null);
    const result = await submitSessionMessage(sessionId, text, attempt.current.id);
    setBusy(null);
    if (result.error !== null) {
      const uncertain = result.error === "network_error" || result.error === "native_delivery_held";
      if (!uncertain) attempt.current = null;
      setError(
        result.error === "chat_terminal_busy"
          ? "Finish the draft or prompt in Terminal first."
          : uncertain
            ? "Delivery uncertain. Check Terminal before retrying."
            : "The message was not sent. " + result.error,
      );
      return;
    }
    attempt.current = null;
    setPending((list) => [...list, { text, status: result.status, after }]);
    edit("");
    pasted.clear();
    pinnedRef.current = true;
    refresh((n) => n + 1);
  };

  const width = "mx-auto w-full max-w-[46rem] px-[clamp(18px,2.1vw,34px)] max-[660px]:px-3.5";
  return (
    <div
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        if (active && !blocked && !busy) pasted.add(imagesOf(e.dataTransfer));
      }}
      data-testid="reading-pane"
      className="flex h-full min-h-0 flex-col bg-surface-900 text-text-primary"
    >
      <div
        ref={scrollerRef}
        data-testid="reading-scroller"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          loadEarlier(el);
        }}
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain text-[14px] leading-[1.55]"
      >
        <div className={width + " space-y-4 pt-[22px] pb-2.5"}>
          {!messages && <p className="text-sm text-text-dim">Loading…</p>}
          {messages?.map((m, i) => {
            const next = messages[i + 1]?.role === "assistant" ? messages[i + 1]?.timestamp : undefined;
            const seconds = m.timestamp && next ? Math.floor((next - m.timestamp) / 1000) : 0;
            return (
              <div key={m.offset ?? i}>
                <MessageView message={m} />
                {m.role === "user" && m.timestamp != null && (
                  <div className="ml-auto mt-1.5 w-fit text-[11px] text-text-dim">
                    {new Date(m.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </div>
                )}
                {!!m.tools?.length && (
                  <details className="group mt-1.5 text-xs text-text-secondary">
                    <summary className="flex h-[33px] cursor-pointer items-center gap-1 border-b border-surface-700/60">
                      {seconds > 0
                        ? "Worked for " + (seconds >= 60 ? Math.floor(seconds / 60) + "m " : "") + (seconds % 60) + "s"
                        : m.tools.length + " tool " + (m.tools.length === 1 ? "call" : "calls")}
                      <ChevronRight size={14} className="group-open:rotate-90" />
                    </summary>
                    <pre className="mt-2 whitespace-pre-wrap break-words rounded-md bg-surface-800 p-3">
                      {m.tools.map((call) => (call.result ? call.name + "\n" + call.result : call.name)).join("\n")}
                    </pre>
                  </details>
                )}
              </div>
            );
          })}
          {pending.map((m, i) => (
            <div key={i}>
              <MessageView message={{ role: "user", text: m.text }} />
              <div role="status" className="ml-auto mt-1 w-fit text-xs text-text-secondary">
                {m.status}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className={width + " pt-2.5 pb-[calc(1rem+env(safe-area-inset-bottom))]"}>
        {error && (
          <p role="alert" className="pb-1 text-xs text-status-error">
            {error}
          </p>
        )}
        {blocked && !readOnly && (
          <button type="button" className="pb-2 text-sm text-brand-400" onClick={onShowTerminal}>
            {waiting ? "Respond in Terminal" : "Run commands in Terminal"}
          </button>
        )}
        <fieldset
          disabled={!!busy || readOnly || waiting}
          className="relative min-w-0 rounded-lg border border-surface-700 bg-surface-800/60 px-2.5 pt-2.5 pb-2 focus-within:border-text-dim"
        >
          <PastedImageChips images={pasted.images} onRemove={pasted.remove} />
          {mention != null && !blocked && active && (
            <FileMatches
              sessionId={sessionId}
              query={mention}
              insert={(path) => {
                edit(
                  draft.slice(0, draft.lastIndexOf("@")) +
                    "@" +
                    (path.includes(" ") ? JSON.stringify(path) : path) +
                    " ",
                );
                field.current?.focus();
              }}
            />
          )}
          <textarea
            ref={field}
            aria-label="Message"
            value={draft}
            rows={2}
            onChange={(e) => edit(e.target.value)}
            onPaste={pasted.onPaste}
            disabled={!!busy || readOnly || waiting}
            placeholder={readOnly ? "Read only" : "Ask anything"}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              const el = e.currentTarget;
              const up = e.key === "ArrowUp";
              if (
                (up || e.key === "ArrowDown") &&
                !e.shiftKey &&
                !e.ctrlKey &&
                !e.altKey &&
                !e.metaKey &&
                el.selectionStart === el.selectionEnd
              ) {
                if (up ? draft.slice(0, el.selectionStart).includes("\n") : draft.slice(el.selectionEnd).includes("\n"))
                  return;
                if (up && !recall.current) {
                  const prompts = messages?.filter((row) => row.role === "user").map((row) => row.text) ?? [];
                  if (prompts.length) recall.current = { prompts, index: prompts.length, original: draft };
                }
                const cursor = recall.current;
                if (!cursor) return;
                e.preventDefault();
                cursor.index = Math.max(0, cursor.index + (up ? -1 : 1));
                const text = cursor.prompts[cursor.index];
                setDraft(text ?? cursor.original);
                if (text === undefined) recall.current = null;
                return;
              }
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                !e.repeat &&
                !window.matchMedia?.("(pointer: coarse)")?.matches
              ) {
                e.preventDefault();
                void send();
              }
            }}
            className="block max-h-[30vh] w-full resize-none bg-transparent px-1.5 py-0.5 text-sm max-[660px]:text-base placeholder:text-text-dim focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              data-testid="reading-picture-input"
              onChange={(e) => {
                const files = Array.from(e.currentTarget.files ?? []);
                e.currentTarget.value = "";
                pasted.add(files);
              }}
            />
            <button
              type="button"
              aria-label="Add picture"
              title="Add picture"
              data-testid="reading-picture"
              className="grid size-8 place-items-center rounded-md hover:bg-surface-700"
              onClick={() => fileRef.current?.click()}
            >
              <Plus size={18} />
            </button>
            <span className="flex-1 text-xs text-text-secondary">
              {tool === "codex" ? "Codex" : tool === "claude" ? "Claude" : ""}
            </span>
            <button
              type="button"
              aria-label={busy ? "Sending" : "Send"}
              data-testid="reading-send"
              disabled={!!blocked || !!busy || pasted.uploading || !(draft.trim() || pasted.ready)}
              className="grid size-8 place-items-center rounded-full bg-text-primary text-surface-950 disabled:opacity-40"
              onClick={() => void send()}
            >
              <ArrowUp size={18} />
            </button>
          </div>
        </fieldset>
      </div>
    </div>
  );
}
