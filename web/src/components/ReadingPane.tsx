import { PhoneViewSwitch } from "./PhoneViewSwitch";
import { Children, isValidElement, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

import { getSessionReading, pasteImage, sendSessionMessage, type ReadingMessage } from "../lib/api";
import { readingBoxOf, type ReadingBox } from "../lib/readingBox";
import { shrinkImage } from "../lib/shrinkImage";
import { escapePastePath } from "./live-terminal/keySequences";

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
function Quote({ children }: { children?: ReactNode }) {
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

/** An agent's reply as the Read view draws it, closing box included. */
export function ReplyMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={MD_COMPONENTS}>
      {text}
    </ReactMarkdown>
  );
}

function MessageView({ message }: { message: ReadingMessage }) {
  if (message.role === "user") {
    return (
      <div
        data-testid="reading-user"
        className="ml-8 whitespace-pre-wrap break-words rounded-lg bg-surface-800 px-3 py-2"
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

/**
 * The phone's Read view (docs/guides/web/terminal.md): the conversation as wrapped text from the agent's
 * transcript, with a message box. `onUnavailable` fires when the session has no readable transcript.
 */
export function ReadingPane({
  sessionId,
  active,
  onShowTerminal,
  onShowForYou,
  forYouCount = 0,
  onUnavailable,
}: {
  sessionId: string;
  active: boolean;
  onShowTerminal: () => void;
  /** Opens the session's For you queue (docs/guides/session-for-you.md). */
  onShowForYou?: () => void;
  forYouCount?: number;
  onUnavailable: () => void;
}) {
  const [messages, setMessages] = useState<ReadingMessage[] | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"send" | "picture" | null>(null);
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

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const reading = await getSessionReading(sessionId, signal, count);
      if (!reading || signal?.aborted) return;
      if (!reading.available) return unavailableRef.current();
      setMore(reading.more === true);
      setMessages((prev) =>
        prev && prev.length === reading.messages.length && prev.at(-1)?.text === reading.messages.at(-1)?.text
          ? prev
          : reading.messages,
      );
    },
    [sessionId, count],
  );

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const tick = () => void load(controller.signal);
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, POLL_MS);
    return () => {
      controller.abort();
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [active, load]);

  // Follow the conversation while the reader is at its end; leave them alone once they scroll up.
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const keep = keepFromBottomRef.current;
    if (keep != null && messages && messages.length > 0) {
      keepFromBottomRef.current = null;
      el.scrollTop = el.scrollHeight - keep;
    } else if (pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // Scrolled to the top with earlier messages left: load them above, keeping what is on screen in place.
  const loadEarlier = (el: HTMLDivElement) => {
    if (!more || keepFromBottomRef.current != null || el.scrollTop > NEAR_TOP_PX) return;
    keepFromBottomRef.current = el.scrollHeight - el.scrollTop;
    setCount((c) => c + PAGE);
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy("send");
    setError(null);
    const failure = await sendSessionMessage(sessionId, text);
    setBusy(null);
    if (failure) return setError("The message was not sent. Try again.");
    setDraft("");
    pinnedRef.current = true;
    void load();
  };

  const attach = async (files: File[]) => {
    if (files.length === 0) return;
    setBusy("picture");
    setError(null);
    const paths = await Promise.all(files.map(async (f) => pasteImage(sessionId, await shrinkImage(f))));
    const ok = paths.filter((p): p is string => p != null).map(escapePastePath);
    if (ok.length > 0) setDraft((d) => `${d}${d && !/\s$/.test(d) ? " " : ""}${ok.join(" ")} `);
    if (ok.length < files.length) setError("A picture could not be uploaded.");
    setBusy(null);
  };

  const button = "h-10 rounded-md px-3 text-sm transition-colors disabled:opacity-40";
  return (
    <div data-testid="reading-pane" className="flex h-full min-h-0 flex-col bg-surface-900 text-text-primary">
      <div className="flex justify-end border-b border-surface-700/40 px-2 py-1.5">
        <PhoneViewSwitch
          reading
          onRead={() => {}}
          onTerminal={onShowTerminal}
          onForYou={onShowForYou}
          forYouCount={forYouCount}
        />
      </div>
      <div
        ref={scrollerRef}
        data-testid="reading-scroller"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          loadEarlier(el);
        }}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden px-3 py-3 text-[16px]"
      >
        {messages === null ? (
          <p className="text-sm text-text-dim">Loading…</p>
        ) : messages.length === 0 ? (
          <p className="text-sm text-text-dim">No messages yet.</p>
        ) : (
          <>
            {messages.map((m, i) => (
              <MessageView key={`${messages.length - i}-${m.role}-${m.text.length}`} message={m} />
            ))}
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="px-3 pb-1 text-xs text-status-error">
          {error}
        </p>
      )}
      <div className="flex flex-col gap-2 border-t border-surface-700/40 p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
        <textarea
          aria-label="Message"
          value={draft}
          rows={2}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Message this session"
          // 16px stops iOS from zooming the page on focus.
          style={{ fontSize: "16px" }}
          className="max-h-[30vh] w-full resize-none rounded-md border border-surface-700 bg-surface-950 px-2 py-1.5 text-text-primary placeholder:text-text-dim focus:border-brand-600 focus:outline-none"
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
              void attach(files);
            }}
          />
          <button
            type="button"
            disabled={busy !== null}
            data-testid="reading-picture"
            className={`${button} border border-surface-700 text-text-primary active:bg-surface-800`}
            onClick={() => fileRef.current?.click()}
          >
            <span className="inline-flex items-center gap-1.5">
              <svg
                aria-hidden="true"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <circle cx="9" cy="9" r="2" />
                <path d="m21 15-5-5L5 21" />
              </svg>
              {busy === "picture" ? "Uploading…" : "Add picture"}
            </span>
          </button>
          <span className="flex-1" />
          <button
            type="button"
            disabled={busy !== null || !draft.trim()}
            data-testid="reading-send"
            className={`${button} bg-brand-600 px-4 font-semibold text-white active:bg-brand-700`}
            onClick={() => void send()}
          >
            {busy === "send" ? "Sending…" : "Send"}
          </button>
        </div>
      </div>
    </div>
  );
}
