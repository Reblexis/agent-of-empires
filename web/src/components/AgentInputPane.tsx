// Everything said to the session's agent, oldest first and live (docs/guides/agent-input.md).

import { ArrowDown, Bell, ChevronRight, Clock, Info, Send, SquareTerminal, User, Webhook } from "lucide-react";
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getSessionInput, type AgentInput } from "../lib/api";
import { previewOf } from "../lib/agentInput";
import { safeGetItem, safeSetItem } from "../lib/safeStorage";
import { requestOpenSession } from "../lib/sessionRoute";
import type { SessionResponse } from "../lib/types";

const PAGE = 200;
const POLL_MS = 3000;
const PIN_PX = 24;
const FOLD_PX = 480;
const FILTER_KEY = "aoe-input-filter";
const MESSAGE_SOURCES = new Set(["person", "send", "scheduled"]);

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });

const QUIET_ICON = { reminder: Info, hook: Webhook, notification: Bell, harness: SquareTerminal } as const;

function sizeOf(text: string): string | null {
  const bytes = new Blob([text]).size;
  return bytes < 1024 ? null : `${Math.round(bytes / 1024)} KB`;
}

const MessageBody = memo(function MessageBody({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (ref.current) setTall(ref.current.scrollHeight > FOLD_PX + 40);
  }, [text]);
  const folded = tall && !open;
  return (
    <div className="ml-5 mt-0.5">
      <div className="relative">
        <div
          ref={ref}
          className={`max-w-[72ch] whitespace-pre-wrap text-[13px] leading-[19px] text-text-primary [overflow-wrap:anywhere] ${folded ? "overflow-hidden" : ""}`}
          style={folded ? { maxHeight: FOLD_PX } : undefined}
        >
          {text.trim()}
        </div>
        {folded && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-surface-900 to-transparent"
          />
        )}
      </div>
      {tall && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="mt-1 cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11px] text-text-secondary hover:bg-surface-800 hover:text-text-primary"
        >
          {open ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  );
});

function Time({ at, show = true }: { at?: number | null; show?: boolean }) {
  if (at == null) return null;
  const d = new Date(at);
  return (
    <time
      dateTime={d.toISOString()}
      title={d.toLocaleString()}
      className="ml-auto min-w-9 shrink-0 whitespace-nowrap text-right font-mono text-[11px] tabular-nums text-text-dim"
    >
      {show ? clock.format(d) : ""}
    </time>
  );
}

function MessageRow({ input, title }: { input: AgentInput; title: (id: string) => string | null }) {
  let who: React.ReactNode;
  let Icon = User;
  let color = "text-brand-400";
  if (input.source === "send") {
    Icon = Send;
    color = "text-accent-500";
    const name = input.sender ? title(input.sender) : null;
    who =
      input.sender && name ? (
        <a
          href={`/session/${encodeURIComponent(input.sender)}`}
          onClick={(e) => {
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
              e.preventDefault();
              requestOpenSession(input.sender!);
            }
          }}
          className="truncate hover:underline"
        >
          {name}
        </a>
      ) : (
        <span className="truncate">{input.sender ?? "aoe send"}</span>
      );
  } else if (input.source === "scheduled") {
    Icon = Clock;
    color = "text-text-primary";
    who = <span className="truncate">{input.label || "Scheduled"}</span>;
  } else {
    who = <span className="truncate">You</span>;
  }
  return (
    <li data-testid="agent-input" data-source={input.source} className="pt-2 pb-2.5">
      <div className="flex min-h-5 items-center gap-1.5">
        <Icon size={14} aria-hidden className={`shrink-0 ${color}`} />
        <span className={`min-w-0 font-mono text-xs font-medium ${color} flex`}>{who}</span>
        {input.source === "person" && input.label === "queued" && (
          <span className="rounded border border-surface-600 px-1.5 font-mono text-[10px] uppercase tracking-wider text-text-dim">
            queued
          </span>
        )}
        <Time at={input.timestamp} />
      </div>
      <MessageBody text={input.text} />
    </li>
  );
}

function QuietRow({
  input,
  open,
  onToggle,
  showTime,
}: {
  input: AgentInput;
  open: boolean;
  onToggle: () => void;
  showTime: boolean;
}) {
  const Icon = QUIET_ICON[input.source as keyof typeof QUIET_ICON] ?? Info;
  const size = useMemo(() => sizeOf(input.text), [input.text]);
  const preview = useMemo(() => previewOf(input), [input]);
  return (
    <li data-testid="agent-input" data-source={input.source}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={`flex min-h-11 w-full cursor-pointer items-center gap-1.5 rounded-md px-1 text-left text-text-dim hover:bg-surface-800 md:min-h-[30px] ${open ? "sticky top-0 z-[1] bg-surface-900" : ""}`}
      >
        <ChevronRight
          size={12}
          aria-hidden
          className={`shrink-0 transition-transform duration-200 ease-out ${open ? "rotate-90" : ""}`}
        />
        <Icon size={14} aria-hidden className="shrink-0" />
        <span className="shrink-0 font-mono text-xs text-text-secondary">{input.label || input.source}</span>
        <span className="min-w-0 flex-1 truncate text-xs">{preview}</span>
        {size && <span className="shrink-0 font-mono text-[11px]">{size}</span>}
        <Time at={input.timestamp} show={showTime} />
      </button>
      {open && (
        <pre className="mb-2 ml-5 whitespace-pre-wrap rounded-md border border-surface-700 bg-surface-950 p-2.5 font-mono text-xs leading-[18px] text-text-secondary [overflow-wrap:anywhere]">
          {input.text}
          {input.truncated ? "\n…" : ""}
        </pre>
      )}
    </li>
  );
}

export function AgentInputPane({
  sessionId,
  sessions,
}: {
  sessionId: string | null | undefined;
  sessions: SessionResponse[];
}) {
  const [inputs, setInputs] = useState<AgentInput[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [failed, setFailed] = useState(false);
  const [more, setMore] = useState(false);
  const [count, setCount] = useState(PAGE);
  const [all, setAll] = useState(() => safeGetItem(FILTER_KEY) !== "messages");
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const [unseen, setUnseen] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastSeen = useRef<number | null>(null);
  const keepFromBottom = useRef<number | null>(null);

  useEffect(() => {
    safeSetItem(FILTER_KEY, all ? "all" : "messages");
  }, [all]);

  useEffect(() => {
    if (!sessionId) return;
    const controller = new AbortController();
    let cursor: string | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const result = await getSessionInput(sessionId, controller.signal, count, cursor);
      if (controller.signal.aborted) return;
      if (!result) setFailed(true);
      else if (!result.unchanged) {
        setFailed(false);
        cursor = result.revision;
        setAvailable(result.available);
        const rows = result.inputs ?? [];
        setMore(result.more === true && rows.length < 2000);
        setInputs((prev) => (prev && JSON.stringify(prev) === JSON.stringify(rows) ? prev : rows));
      }
      timer = setTimeout(tick, cursor && result ? 100 : POLL_MS);
    };
    timer = setTimeout(tick, 0);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [sessionId, count]);

  const shown = useMemo(() => (inputs ?? []).filter((i) => all || MESSAGE_SOURCES.has(i.source)), [inputs, all]);
  // One transcript line can hold several inputs, so a key is its offset and place on the line.
  const keys = useMemo(() => {
    const map = new Map<AgentInput, string>();
    let previous = -1;
    let n = 0;
    for (const input of inputs ?? []) {
      n = input.offset === previous ? n + 1 : 0;
      previous = input.offset;
      map.set(input, `${input.offset}:${n}`);
    }
    return map;
  }, [inputs]);
  // Day headers and repeated minutes, worked out once per list.
  const rows = useMemo(() => {
    const labels = shown.map((input) => {
      const at = input.timestamp != null ? new Date(input.timestamp) : null;
      return { day: at ? day.format(at) : "", minute: at ? clock.format(at) : "" };
    });
    // The last known day before each row, for its header.
    const before = labels.reduce<string[]>((acc, _, i) => {
      acc.push(i === 0 ? "" : labels[i - 1]!.day || acc[i - 1]!);
      return acc;
    }, []);
    return shown.map((input, i) => {
      const { day: dayLabel, minute } = labels[i]!;
      return {
        input,
        header: dayLabel && dayLabel !== before[i] ? dayLabel : null,
        showTime: i === 0 || minute !== labels[i - 1]!.minute,
        key: keys.get(input)!,
      };
    });
  }, [shown, keys]);
  const messageCount = useMemo(() => (inputs ?? []).filter((i) => MESSAGE_SOURCES.has(i.source)).length, [inputs]);

  // Follow new inputs only while at the bottom; otherwise count them on the pill.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const newest = shown.length ? shown[shown.length - 1]!.offset : null;
    if (keepFromBottom.current != null) {
      el.scrollTop = el.scrollHeight - keepFromBottom.current;
      keepFromBottom.current = null;
    } else if (pinned.current) {
      el.scrollTop = el.scrollHeight;
    } else if (newest != null && lastSeen.current != null && newest > lastSeen.current) {
      setUnseen(shown.filter((i) => i.offset > lastSeen.current!).length);
      return;
    }
    lastSeen.current = newest;
  }, [shown]);

  const titles = useMemo(() => new Map(sessions.map((s) => [s.id, s.title])), [sessions]);
  const title = (id: string) => titles.get(id) ?? null;

  if (!sessionId) return <Status text="No session selected" />;
  if (!available) return <Status text="No transcript for this session" />;

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight <= PIN_PX;
    if (pinned.current && unseen) {
      setUnseen(0);
      lastSeen.current = shown.length ? shown[shown.length - 1]!.offset : null;
    }
  };
  const toBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };
  const earlier = () => {
    const el = scroller.current;
    if (el) keepFromBottom.current = el.scrollHeight - el.scrollTop;
    setCount((c) => c + PAGE);
  };

  return (
    <div
      data-testid="agent-input-pane"
      className="relative flex flex-col flex-1 min-h-0 min-w-0 bg-surface-900 text-left"
    >
      <div
        role="group"
        aria-label="Input filter"
        className="mx-3 my-2 grid h-11 shrink-0 grid-cols-2 rounded-md bg-surface-950 p-[3px] md:h-9"
      >
        {([false, true] as const).map((wantAll) => {
          const selected = all === wantAll;
          return (
            <button
              key={String(wantAll)}
              type="button"
              aria-pressed={selected}
              onClick={() => {
                pinned.current = true;
                setAll(wantAll);
              }}
              className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs font-medium ${selected ? "bg-surface-800 shadow-sm text-text-primary" : "text-text-secondary hover:bg-surface-850"}`}
            >
              <span>{wantAll ? "All" : "Messages"}</span>{" "}
              <span className="font-mono tabular-nums text-text-secondary">
                {inputs ? (wantAll ? inputs.length : messageCount) : ""}
              </span>
            </button>
          );
        })}
      </div>
      {failed && (
        <p role="alert" className="px-3 text-xs text-status-error-text">
          Could not refresh Input
        </p>
      )}
      <div ref={scroller} onScroll={onScroll} className="flex-1 min-h-0 overflow-y-auto px-3 pb-3">
        {more && (
          <button
            type="button"
            onClick={earlier}
            className="my-1 cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11px] text-text-secondary hover:bg-surface-800 hover:text-text-primary"
          >
            Earlier
          </button>
        )}
        {inputs && shown.length === 0 && (
          <p role="status" className="py-2 text-xs text-text-secondary">
            {all ? "Nothing sent yet" : "No messages yet"}
          </p>
        )}
        <ol>
          {rows.map(({ input, header, showTime, key }) => {
            return (
              <Fragment key={key}>
                {header && <li className="pt-3 pb-1 text-[11px] font-medium text-text-dim">{header}</li>}
                {MESSAGE_SOURCES.has(input.source) ? (
                  <MessageRow input={input} title={title} />
                ) : (
                  <QuietRow
                    input={input}
                    showTime={showTime}
                    open={opened.has(key)}
                    onToggle={() =>
                      setOpened((prev) => {
                        const next = new Set(prev);
                        if (next.has(key)) next.delete(key);
                        else next.add(key);
                        return next;
                      })
                    }
                  />
                )}
              </Fragment>
            );
          })}
        </ol>
      </div>
      {unseen > 0 && (
        <button
          type="button"
          onClick={toBottom}
          className="absolute bottom-3 left-1/2 flex h-8 -translate-x-1/2 cursor-pointer items-center gap-1 rounded-md bg-brand-600 px-3 text-xs font-medium text-surface-950"
        >
          <ArrowDown size={14} aria-hidden />
          {unseen} new
        </button>
      )}
    </div>
  );
}

function Status({ text }: { text: string }) {
  return (
    <div data-testid="agent-input-pane" className="flex flex-col flex-1 min-h-0 bg-surface-900 px-3 py-2 text-left">
      <p role="status" className="text-xs text-text-secondary">
        {text}
      </p>
    </div>
  );
}
