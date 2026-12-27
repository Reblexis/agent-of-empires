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

import { ChatFollowUps } from "./ChatFollowUps";
import { ChatModel, modelName, type Chosen } from "./ChatModel";
import { ChatQuestion } from "./ChatQuestion";
import { sendableSlash, SlashList, slashItems, useAgentSkills, type SlashItem } from "./ChatSlash";
import { CopyButton } from "./CopyButton";
import { submissionId, useFollowUps, type FollowUp } from "../hooks/useFollowUps";
import { usePendingSends } from "../hooks/usePendingSends";
import {
  answerChatQuestion,
  stopChatTurn,
  fetchSkills,
  type ChatInfo,
  type ChatQuestion as Question,
  getSessionReading,
  submitSessionMessage,
  type ReadingMessage,
} from "../lib/api";
import { fuzzyFilter, useFilesIndex } from "./acp/useFilesIndex";
import { useMobileKeyboard } from "../hooks/useMobileKeyboard";
import { imagesOf, usePastedImages, withImagePaths } from "../lib/usePastedImages";
import { PastedImageChips } from "./PastedImageChips";
import { readingBoxOf, type ReadingBox } from "../lib/readingBox";

const TERMINAL_BUSY = "Finish the draft or prompt in Terminal first.";
const POLL_MS = 3000;
/** With no answer about the conversation for this long, the session opens in Terminal. */
const FIRST_READING_MS = 7000;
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
    <div className="relative my-2">
      <pre className="overflow-x-auto rounded-md bg-surface-950 p-2 pr-10 text-[13px]">{children}</pre>
      <CopyButton
        text={textOf(children).replace(/\n$/, "")}
        label="Copy code"
        className="absolute right-0.5 top-0.5 bg-surface-950"
      />
    </div>
  ),
  table: ({ children }: { children?: ReactNode }) => (
    <div className="my-2 overflow-x-auto">
      <table className="text-[14px]">{children}</table>
    </div>
  ),
};

const INTERRUPTED = /^\[Request interrupted by user[^\]]*\]$/;

function MessageView({ message }: { message: ReadingMessage }) {
  if (message.role === "user" && INTERRUPTED.test(message.text)) {
    return <p className="text-xs text-text-dim">Stopped</p>;
  }
  if (message.role === "user") {
    return (
      <div
        data-quotable
        data-testid="reading-user"
        className="ml-auto max-w-[80%] max-[660px]:max-w-[94%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg border border-surface-700/40 bg-surface-800 px-[15px] py-[11px]"
      >
        {message.text}
      </div>
    );
  }
  return (
    <div className="group/reply">
      <div
        data-quotable
        data-testid="reading-assistant"
        className="acp-markdown acp-markdown-body break-words leading-relaxed"
      >
        <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={MD_COMPONENTS}>
          {message.text}
        </ReactMarkdown>
      </div>
      <CopyButton
        text={message.text}
        label="Copy reply"
        className="-ml-2 opacity-0 focus-visible:opacity-100 group-hover/reply:opacity-100 pointer-coarse:opacity-100"
      />
    </div>
  );
}

function ToolObject({ text }: { text: string }) {
  return <span className="ml-2 font-mono font-normal text-text-secondary [overflow-wrap:anywhere]">{text}</span>;
}

function SkillMatches({ query, insert }: { query: string; insert: (name: string) => void }) {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    void fetchSkills().then((data) => {
      if (!active || !data?.roots || !data.skills) return;
      const roots = new Set(data.roots.filter((r) => r.consumers.includes("codex")).map((r) => r.id));
      setNames([
        ...new Set(
          data.skills
            .filter((s) => s.provenance.kind === "external" && roots.has(s.provenance.root))
            .map((s) => s.name)
            .filter((s) => /^[a-zA-Z0-9._-]+$/.test(s)),
        ),
      ]);
    });
    return () => {
      active = false;
    };
  }, []);
  return <Matches labels={names.map((name) => "$" + name)} query={query} insert={insert} />;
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
  if (loading || error) return null;
  return <Matches labels={files} query={query} insert={insert} />;
}
function Matches({ labels, query, insert }: { labels: string[]; query: string; insert: (name: string) => void }) {
  const matches = fuzzyFilter(
    labels.map((label) => ({ label })),
    query,
    12,
  );
  if (!matches.length) return null;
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

function transcriptSelection(scroller: HTMLElement | null): string {
  const quotable = (node: Node | null) => {
    const el = node instanceof Element ? node : node?.parentElement;
    return el && scroller?.contains(el) && el.closest("[data-quotable]");
  };
  const sel = window.getSelection();
  return sel && quotable(sel.anchorNode) && quotable(sel.focusNode) ? sel.toString().trim() : "";
}

function savedText(key: string) {
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function ReadingPane({
  sessionId,
  active,
  onShowTerminal,
  onUnavailable,
  readOnly,
  waiting,
  idle = true,
  running,
  tool,
}: {
  sessionId: string;
  active: boolean;
  onShowTerminal: () => void;
  onUnavailable: () => void;
  readOnly?: boolean;
  waiting?: boolean;
  idle?: boolean;
  running?: boolean;
  tool?: string;
}) {
  const attempt = useRef<{ text: string; id: string; after: number } | null>(null);
  const queue = useFollowUps(sessionId);
  const [stopping, setStopping] = useState(false);
  const [stopFailed, setStopFailed] = useState(false);
  const lastSent = useRef("");
  const [info, setInfo] = useState<ChatInfo>();
  const [messages, setMessages] = useState<ReadingMessage[] | null>(null);
  // The status can say running long after an interruption. Codex's own record is right at once;
  // for Claude a confirmed Stop holds until the status follows or a new reply appears.
  const turnMark = (tool === "codex" ? info?.turn_id : messages?.findLast((m) => m.role === "assistant")?.offset) ?? "";
  const [stopped, setStopped] = useState<string | number | null>(null);
  const underway = tool === "codex" && info?.turn_seen ? (running || idle) && !!info.turn_id : running;
  if (stopped !== null && (!(running || underway) || (turnMark !== "" && turnMark !== stopped))) setStopped(null);
  const working = underway && stopped === null;
  if (!working && stopFailed) setStopFailed(false);
  const canSendNext = (idle || !!running) && !working && !waiting;
  const agent = { codex: "Codex", claude: "Claude" }[tool ?? ""] ?? "";
  const contextShare =
    info?.tokens != null && info.context != null && info.context > 0
      ? Math.round((100 * info.tokens) / info.context) + "%"
      : null;
  const [pending, setPending] = usePendingSends(sessionId);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [answering, setAnswering] = useState(false);
  const [answerError, setAnswerError] = useState<{ to: Question; text: string } | null>(null);
  const [revision, refresh] = useState(0);
  const draftKey = "aoe.chat." + sessionId;
  const [draft, setDraft] = useState(() => savedText(draftKey));
  const draftRef = useRef(draft);
  useLayoutEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  const recall = useRef<{ prompts: string[]; index: number; original: string } | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const skill = tool === "codex" ? /(?:^|\s)\$([^\s$]*)$/.exec(draft)?.[1] : undefined;
  const mention = /(?:^|\s)@([^\s@]*)$/.exec(draft)?.[1];
  const skills = useAgentSkills(tool, active && !readOnly && /(?:^|\s)\//.test(draft));
  const [closedAt, setClosedAt] = useState<string | null>(null);
  const [mark, setMark] = useState(0);
  const slash = active && !readOnly && closedAt !== draft ? slashItems(tool, draft, skills) : null;
  const marked = slash?.length ? Math.min(mark, slash.length - 1) : 0;
  const [choosing, setChoosing] = useState(false);
  // What was chosen here holds until the agent's own record names something new.
  const recorded = [info?.model, info?.effort].join();
  const [chosen, setChosen] = useState<(Chosen & { over: string }) | null>(null);
  if (chosen && chosen.over !== recorded) setChosen(null);
  const model: Chosen | null =
    chosen ?? (info?.model ? { model: modelName(info.model), effort: info.effort ?? null } : null);
  const [beforeQuote, setBeforeQuote] = useState<string | null>(null);
  const edit = useCallback(
    (text: string) => {
      recall.current = null;
      setBeforeQuote(null);
      setMark(0);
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
  const stop = async () => {
    if (!active || !working || readOnly || stopping) return;
    setStopping(true);
    const { outcome, returned } = await stopChatTurn(sessionId, lastSent.current);
    setStopFailed(outcome !== "done");
    if (outcome === "done") setStopped(turnMark);
    if (returned && !draftRef.current) edit(returned);
    setStopping(false);
    refresh((n) => n + 1);
  };
  const [busy, setBusy] = useState<"send" | null>(null);
  const pasted = usePastedImages(sessionId);
  const { keyboardHeight } = useMobileKeyboard();
  const [error, setError] = useState<string | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [selection, setSelection] = useState("");
  const [pressedQuote, setPressedQuote] = useState<string | null>(null);
  const quoteText = pressedQuote ?? selection;
  const showQuote = !!quoteText && menu === null;
  if ((!active || readOnly) && (selection || pressedQuote !== null || menu !== null)) {
    setSelection("");
    setPressedQuote(null);
    setMenu(null);
  }
  // Touch focus can collapse the native selection before the click arrives.
  const captureQuote = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (event.button === 0) setPressedQuote(transcriptSelection(scrollerRef.current));
  };
  useEffect(() => {
    if (!active || readOnly) return;
    const update = () => setSelection(transcriptSelection(scrollerRef.current));
    const release = () => setPressedQuote(null);
    document.addEventListener("pointerdown", release, true);
    document.addEventListener("pointercancel", release);
    document.addEventListener("click", release);
    window.addEventListener("blur", release);
    document.addEventListener("selectionchange", update);
    const clear = (e: KeyboardEvent) => {
      release();
      if (e.key !== "Escape") return;
      setMenu(null);
      if (transcriptSelection(scrollerRef.current)) window.getSelection()?.removeAllRanges();
    };
    document.addEventListener("keydown", clear);
    return () => {
      document.removeEventListener("pointerdown", release, true);
      document.removeEventListener("pointercancel", release);
      document.removeEventListener("click", release);
      window.removeEventListener("blur", release);
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("keydown", clear);
    };
  }, [active, readOnly]);
  const quote = (text: string) => {
    const lines = text
      .split("\n")
      .map((line) => "> " + line)
      .join("\n");
    edit([draft, lines].filter(Boolean).join("\n\n") + "\n\n");
    setBeforeQuote(draft);
    setMenu(null);
    window.getSelection()?.removeAllRanges();
    field.current?.focus();
    requestAnimationFrame(() => {
      const input = field.current;
      if (!input || input !== document.activeElement) return;
      input.setSelectionRange(input.value.length, input.value.length);
      input.scrollTop = input.scrollHeight;
    });
  };
  const appendText = (suffix: string) => {
    const prefix = draft && !/\s$/.test(draft) ? draft + " " : draft;
    edit(prefix + suffix);
    setMenu(null);
    field.current?.focus();
  };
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

  const shown = useEffectEvent(() => messages !== null);
  const confirmAttempt = useEffectEvent((rows: ReadingMessage[]) => {
    const first = queue.items[0];
    if (
      !busy &&
      first?.after != null &&
      rows.some((row, i) => row.role === "user" && (row.offset ?? i) > first.after! && row.text === first.text)
    ) {
      queue.update(queue.items.slice(1));
      setError(null);
    }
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
    let cursor: string | undefined;
    const load = async (signal: AbortSignal) => {
      const reading = await getSessionReading(sessionId, signal, count, cursor);
      if (signal?.aborted) return;
      cursor = reading?.revision;
      // Once a conversation is shown, a failed request says nothing about it; the next one may work.
      if (shown() && (!reading || reading.unchanged)) return;
      if (!reading?.messages || (!reading.available && !reading.fresh)) return unavailableRef.current();
      setInfo(reading.info);
      setQuestions((prev) => {
        const next = reading.questions ?? [];
        return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
      });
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
      if (!controller.signal.aborted) timer = setTimeout(tick, cursor ? 100 : POLL_MS);
    };
    timer = setTimeout(tick, 0);
    const giveUp = setTimeout(() => {
      if (!shown()) unavailableRef.current();
    }, FIRST_READING_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearTimeout(giveUp);
    };
  }, [active, sessionId, count, revision, setPending]);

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

  // The soft keyboard, a banner or a growing draft shortens the list; a reader at its end stays there.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (pinnedRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Scrolled to the top with earlier messages left: load them above, keeping what is on screen in place.
  const loadEarlier = (el: HTMLDivElement) => {
    if (!more || keepFromBottomRef.current != null || el.scrollTop > NEAR_TOP_PX) return;
    keepFromBottomRef.current = el.scrollHeight - el.scrollTop;
    setCount((c) => c + PAGE);
  };

  const question = readOnly ? undefined : questions[0];
  const answer = async (choice: { option: number } | { text: string }) => {
    if (!question || answering || !active) return;
    setAnswering(true);
    setAnswerError(null);
    if (question.live) {
      const { outcome } = await answerChatQuestion(sessionId, question, choice);
      if (outcome !== "done")
        setAnswerError({
          to: question,
          text: outcome === "refused" ? "Not answered. Answer it in Terminal." : "Answer unconfirmed. Check Terminal.",
        });
    } else {
      // Codex closed the question with its turn, so the answer is a message that repeats it.
      const text = question.title + "\n" + ("text" in choice ? choice.text : question.options[choice.option]);
      const after = messages?.at(-1)?.offset ?? (messages?.length ?? 0) - 1;
      const result = await submitSessionMessage(sessionId, text, submissionId());
      if (result.error === null) {
        setPending((list) => [...list, { text, status: result.status, after, at: Date.now() }]);
        setQuestions((list) => list.slice(1));
      } else setAnswerError({ to: question, text: "Not sent. " + result.error });
    }
    setAnswering(false);
    refresh((n) => n + 1);
  };

  const deliveryUncertain = error?.startsWith("Delivery uncertain") === true;
  const command = (text: string) => text.trimStart().startsWith("/");
  const unsendable = command(draft) && !sendableSlash(tool, draft, skills);
  const blocked = readOnly || waiting || unsendable;
  const take = (item: SlashItem) => {
    const before = draft.slice(0, draft.lastIndexOf("/"));
    if (item.text === "/model") {
      edit(before);
      setChoosing(true);
    } else edit(before + item.text + " ");
    field.current?.focus();
  };
  const stage = () => {
    const text = withImagePaths(draft, pasted.images);
    if (!text || readOnly || busy || pasted.uploading || !active || text.startsWith("/") || attempt.current) return;
    queue.update([...queue.items, { id: submissionId(), text }]);
    edit("");
    pasted.clear();
  };
  const send = async (item?: FollowUp) => {
    const written = draft;
    const text = item?.text ?? withImagePaths(draft, pasted.images);
    if (!item && queue.items[0]?.after != null && queue.items[0].text === text) return;
    if (!text || busy || readOnly || waiting || pasted.uploading || !active) return;
    if (command(text) && !sendableSlash(tool, text, skills)) return;
    if (item && (!canSendNext || item !== queue.items[0] || item.after != null || attempt.current)) return;
    const after = messages?.at(-1)?.offset ?? (messages?.length ?? 0) - 1;
    if (!item && attempt.current?.text !== text) attempt.current = { text, after, id: submissionId() };
    if (item) queue.update([{ ...item, after }, ...queue.items.slice(1)]);
    setBusy("send");
    setError(null);
    const result = await submitSessionMessage(sessionId, text, item?.id ?? attempt.current!.id);
    setBusy(null);
    if (result.error !== null) {
      const uncertain = result.error === "network_error" || result.error === "native_delivery_held";
      if (uncertain) refresh((n) => n + 1);
      if (!uncertain) {
        attempt.current = null;
        if (item) queue.update(queue.items);
      }
      setError(
        result.error === "chat_terminal_busy"
          ? TERMINAL_BUSY
          : uncertain
            ? "Delivery uncertain. Check Terminal before retrying."
            : "The message was not sent. " + result.error,
      );
      return;
    }
    attempt.current = null;
    lastSent.current = text;
    setStopped(null);
    // The record writes a command in its own form, so no entry would ever confirm it.
    if (!command(text)) setPending((list) => [...list, { text, status: result.status, after, at: Date.now() }]);
    if (item) queue.update(queue.items.slice(1));
    else {
      // The box stays open while the message is on its way; keep what was added to it since.
      const now = draftRef.current;
      edit(now.startsWith(written) ? now.slice(written.length).trimStart() : now);
      pasted.clear();
    }
    pinnedRef.current = true;
    refresh((n) => n + 1);
  };

  const modelLabel = model ? [model.model, model.effort].filter(Boolean).join(" · ") : agent;
  // A press must not take focus from the box, which would close the soft keyboard.
  const keepKeyboard = (e: React.PointerEvent) => e.preventDefault();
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
      // Where the keyboard covers the page instead of shrinking it, lift the box above it.
      style={keyboardHeight > 0 ? { paddingBottom: keyboardHeight } : undefined}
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
          {messages?.length === 0 && !pending.length && (
            <p className="text-sm text-text-dim">No messages yet. Write the first one below.</p>
          )}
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
                      <span className="shrink-0">
                        {seconds > 0
                          ? "Worked for " +
                            (seconds >= 60 ? Math.floor(seconds / 60) + "m " : "") +
                            (seconds % 60) +
                            "s"
                          : m.tools.length + " tool " + (m.tools.length === 1 ? "call" : "calls")}
                      </span>
                      {working && i === messages.length - 1 && m.tools.at(-1)?.about && (
                        <span className="min-w-0 truncate font-mono group-open:hidden">{m.tools.at(-1)?.about}</span>
                      )}
                      <ChevronRight size={14} className="shrink-0 group-open:rotate-90" />
                    </summary>
                    {m.tools.map((call, index) =>
                      call.child || call.status || call.diff || call.result ? (
                        <details key={index} className="mt-2 rounded-md bg-surface-800 p-3 [overflow-wrap:anywhere]">
                          <summary className="cursor-pointer font-medium text-text-primary">
                            {call.name}
                            {call.about && <ToolObject text={call.about} />}
                          </summary>
                          <div data-quotable className="max-h-64 overflow-auto">
                            {!call.child && call.status && <p>{call.status}</p>}
                            {call.child && (
                              <p className="select-text font-mono">
                                Child {call.child}
                                {call.status ? " · " + call.status : ""}
                              </p>
                            )}
                            {call.diff && (
                              <pre className="mt-1 whitespace-pre-wrap">
                                {call.diff
                                  .trimEnd()
                                  .split("\n")
                                  .map((line, i) => {
                                    const change = line.startsWith("+")
                                      ? "added"
                                      : line.startsWith("-")
                                        ? "removed"
                                        : undefined;
                                    return (
                                      <span
                                        key={i}
                                        data-change={change}
                                        className={
                                          change === "added"
                                            ? "bg-status-running/15 text-status-running"
                                            : change === "removed"
                                              ? "bg-status-error/15 text-status-error"
                                              : ""
                                        }
                                      >
                                        {line}
                                        {"\n"}
                                      </span>
                                    );
                                  })}
                              </pre>
                            )}
                            {call.result && <pre className="mt-1 whitespace-pre-wrap">{call.result}</pre>}
                          </div>
                        </details>
                      ) : (
                        <p key={index} data-quotable className="mt-2">
                          {call.name}
                          {call.about && <ToolObject text={call.about} />}
                        </p>
                      ),
                    )}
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
            {error === TERMINAL_BUSY && (
              <button type="button" className="ml-2 min-h-8 text-text-primary underline" onClick={onShowTerminal}>
                Open Terminal
              </button>
            )}
          </p>
        )}
        {stopped !== null && <p className="text-xs text-text-secondary">Stopped. The status has not caught up yet.</p>}
        {blocked && !readOnly && !slash?.length && (
          <button type="button" className="pb-2 text-sm text-brand-400" onClick={onShowTerminal}>
            {waiting ? "Respond in Terminal" : "Run commands in Terminal"}
          </button>
        )}
        {question && (
          <ChatQuestion
            key={question.call_id + question.index}
            question={question}
            count={questions.length}
            busy={answering}
            error={answerError?.to === question ? answerError.text : null}
            answer={(choice) => void answer(choice)}
            onShowTerminal={onShowTerminal}
          />
        )}
        {working && (
          <div className="flex items-center gap-2 text-xs text-text-secondary">
            Working
            {stopFailed && <span role="alert">Stop unconfirmed.</span>}
            {!readOnly && !stopFailed ? (
              <button
                type="button"
                disabled={stopping}
                className="ml-auto min-h-8 px-2 text-text-primary"
                onClick={() => void stop()}
              >
                {stopping ? "Stopping…" : "Stop"}
              </button>
            ) : (
              <button type="button" className="ml-auto min-h-8" onClick={onShowTerminal}>
                Open Terminal
              </button>
            )}
          </div>
        )}
        {!readOnly && (
          <ChatFollowUps
            items={queue.items}
            update={queue.update}
            canSend={canSendNext && !deliveryUncertain && !!messages}
            busy={!!busy}
            send={(item) => void send(item)}
          />
        )}
        <fieldset
          disabled={readOnly}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            setMenu(null);
            setChoosing(false);
            setClosedAt(draft);
          }}
          onBlur={(e) => {
            if (e.currentTarget.contains(e.relatedTarget)) return;
            setMenu(null);
            setChoosing(false);
          }}
          className="@container relative min-w-0 rounded-lg border border-surface-700 bg-surface-800/60 px-2.5 pt-2.5 pb-2 focus-within:border-text-dim"
        >
          <PastedImageChips images={pasted.images} onRemove={pasted.remove} />
          {skill != null && !readOnly && active && (
            <SkillMatches
              query={skill}
              insert={(name) => {
                edit(draft.slice(0, draft.lastIndexOf("$")) + name + " ");
                field.current?.focus();
              }}
            />
          )}
          {slash && <SlashList items={slash} marked={marked} take={take} />}
          {mention != null && !readOnly && active && (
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
            onFocus={() => {
              setMenu(null);
              setClosedAt(null);
            }}
            onChange={(e) => {
              setMenu(null);
              edit(e.target.value);
            }}
            onPaste={busy ? undefined : pasted.onPaste}
            disabled={readOnly}
            placeholder={readOnly ? "Read only" : waiting ? "Draft a follow-up…" : "Ask anything"}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              const el = e.currentTarget;
              const up = e.key === "ArrowUp";
              if (slash?.length && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
                if (up || e.key === "ArrowDown") {
                  e.preventDefault();
                  return setMark((marked + (up ? -1 : 1) + slash.length) % slash.length);
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  return take(slash[marked]!);
                }
              }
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
            className="block [field-sizing:content] min-h-[calc(2lh+0.25rem)] max-h-[min(7lh,22dvh)] w-full resize-none overflow-y-auto bg-transparent px-1.5 py-0.5 text-sm max-[660px]:text-base placeholder:text-text-dim focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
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
              aria-label="Add picture, file or quote"
              title="Add to prompt"
              aria-expanded={menu !== null}
              disabled={!!busy}
              onPointerDown={captureQuote}
              data-testid="reading-picture"
              className="grid size-8 place-items-center rounded-md hover:bg-surface-700"
              onClick={() => {
                setChoosing(false);
                setMenu(menu === null ? quoteText : null);
              }}
            >
              <Plus size={18} />
            </button>
            {beforeQuote !== null && !showQuote && (
              <button
                type="button"
                aria-label="Undo quote"
                className="min-h-8 rounded-md px-2 text-xs hover:bg-surface-700"
                onClick={() => {
                  edit(beforeQuote);
                  field.current?.focus();
                }}
              >
                Undo
              </button>
            )}
            {showQuote && (
              <button
                type="button"
                className="min-h-8 rounded-md bg-surface-700 px-2 text-xs"
                aria-label="Quote selection"
                onPointerDown={captureQuote}
                onClick={() => quote(quoteText)}
              >
                Quote
              </button>
            )}
            {menu !== null && (
              <div
                role="group"
                aria-label="Add to prompt"
                className="absolute bottom-full left-0 z-40 mb-2 flex min-w-44 flex-col rounded-lg border border-surface-700 bg-surface-850 p-1 text-sm shadow-lg [&>button]:min-h-10 [&>button]:rounded-md [&>button]:px-3 [&>button]:text-left [&>button:hover]:bg-surface-700"
              >
                {menu && (
                  <button type="button" onClick={() => quote(menu)}>
                    Quote selection
                  </button>
                )}
                {(tool === "claude" || tool === "codex") && (
                  <button type="button" onClick={() => appendText("/")}>
                    Skills and commands
                  </button>
                )}
                <button type="button" onClick={() => appendText("@")}>
                  Workspace file
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenu(null);
                    fileRef.current?.click();
                  }}
                >
                  Attach image
                </button>
              </div>
            )}
            <span className="min-w-0 flex-1 text-xs text-text-secondary [overflow-wrap:anywhere]">
              <span className={showQuote || beforeQuote !== null ? "hidden @[318px]:inline" : undefined}>
                {(tool === "claude" || tool === "codex") && !readOnly ? (
                  <ChatModel
                    sessionId={sessionId}
                    tool={tool}
                    label={modelLabel}
                    current={model}
                    underway={tool === "claude" && !!messages?.length}
                    open={choosing}
                    setOpen={(open) => {
                      setMenu(null);
                      setChoosing(open);
                    }}
                    onChosen={(now) => setChosen({ ...now, over: recorded })}
                    onShowTerminal={onShowTerminal}
                  />
                ) : (
                  modelLabel
                )}
              </span>
            </span>
            {info?.measured_at && (
              <details className="contents text-xs text-text-secondary [&::details-content]:order-last [&::details-content]:min-w-0 [&::details-content]:basis-full [&:not([open])::details-content]:hidden">
                <summary
                  aria-label={
                    contextShare
                      ? "Last turn used " + contextShare + " of context. Show usage details"
                      : "Usage and limits"
                  }
                  className="cursor-pointer list-none p-2 whitespace-nowrap"
                >
                  {contextShare ? (
                    <>
                      <span className="@[318px]:hidden">Usage</span>
                      <span className="hidden @[318px]:inline">{contextShare} of context</span>
                    </>
                  ) : (
                    "Usage"
                  )}
                </summary>
                <div className="order-last mt-1 basis-full border-t border-surface-700 px-1.5 pt-2 pb-0.5 leading-relaxed">
                  {info.tokens != null && (
                    <p>
                      {contextShare
                        ? `Last turn · ${info.tokens} of ${info.context} context tokens (${contextShare})`
                        : (tool === "claude" ? "In context, tokens" : "Last turn tokens") +
                          " · " +
                          info.tokens.toLocaleString()}
                    </p>
                  )}
                  {info.weekly != null && <p>Weekly used · {info.weekly}%</p>}
                  {info.resets_at != null && <p>Resets {new Date(info.resets_at * 1000).toLocaleString()}</p>}
                  <p>As of {new Date(info.measured_at).toLocaleString()}</p>
                </div>
              </details>
            )}
            <button
              type="button"
              className="min-h-8 rounded-md bg-surface-700 px-2 text-xs disabled:opacity-40"
              onPointerDown={keepKeyboard}
              disabled={
                !!busy || pasted.uploading || !(draft.trim() || pasted.ready) || command(draft) || deliveryUncertain
              }
              onClick={stage}
            >
              Queue
            </button>
            <button
              type="button"
              aria-label={busy ? "Sending" : "Send"}
              data-testid="reading-send"
              disabled={!!blocked || !!busy || pasted.uploading || !(draft.trim() || pasted.ready)}
              className="grid size-8 place-items-center rounded-full bg-text-primary text-surface-950 disabled:opacity-40"
              onPointerDown={keepKeyboard}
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
