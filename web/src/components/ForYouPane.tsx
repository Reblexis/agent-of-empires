import { useCallback, useEffect, useState } from "react";
import { closeForYou, getForYou, sendSessionMessage, type ForYouItem } from "../lib/api";
import { answerMessage } from "../lib/forYou";
import { ReplyMarkdown } from "./ReadingPane";

const POLL_MS = 3000;

const KIND: Record<ForYouItem["state"], { label: string; className: string }> = {
  answer: { label: "Needs you", className: "text-status-error" },
  info: { label: "For you", className: "text-status-running" },
  done: { label: "Done", className: "text-text-dim" },
};

function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function Item({
  item,
  readOnly,
  onAnswer,
  onClose,
}: {
  item: ForYouItem;
  readOnly?: boolean;
  onAnswer: (text: string) => Promise<string | null>;
  onClose: (how: "seen" | "done") => void;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const kind = KIND[item.state];
  const needs = item.state === "answer";
  const answer = async (text: string) => {
    if (!text.trim() || busy) return;
    setBusy(true);
    const err = await onAnswer(text.trim());
    setBusy(false);
    setError(err);
    if (!err) setDraft("");
  };
  return (
    <li
      data-testid="for-you-item"
      data-state={item.state}
      className={`flex flex-col gap-1.5 rounded-lg border bg-surface-850/60 px-3.5 py-3 ${needs ? "border-status-error/50" : "border-surface-700/60"}`}
    >
      <div className="flex items-center gap-2">
        <span className={`font-mono text-[11px] uppercase tracking-wider ${kind.className}`}>
          {kind.label} · {item.score}
        </span>
        <span className="font-mono text-[11px] text-text-dim">{timeOf(item.posted_at)}</span>
        {!readOnly && !needs && (
          <button
            type="button"
            onClick={() => onClose("seen")}
            className="ml-auto cursor-pointer rounded px-2 py-1 text-xs text-text-secondary hover:bg-surface-800 hover:text-text-primary"
          >
            Seen
          </button>
        )}
      </div>
      <div className="break-words text-[14px] font-semibold leading-snug text-text-primary">{item.line}</div>
      {item.body && (
        <div className="acp-markdown acp-markdown-body break-words text-[13px] leading-relaxed text-text-secondary">
          <ReplyMarkdown text={item.body} />
        </div>
      )}
      {needs && !readOnly && (
        <div className="mt-1 flex flex-col gap-1.5">
          {(item.options ?? []).map((option) => (
            <button
              key={option}
              type="button"
              disabled={busy}
              onClick={() => void answer(option)}
              className="min-h-11 cursor-pointer rounded-md border border-surface-600 px-3 text-left text-sm text-text-primary hover:border-brand-600"
            >
              {option}
            </button>
          ))}
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void answer(draft);
            }}
          >
            <input
              aria-label="Answer"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={item.options?.length ? "Or say what to change" : "Answer"}
              style={{ fontSize: "16px" }}
              className="h-11 min-w-0 flex-1 rounded-md border border-surface-700 bg-surface-950 px-3 text-text-primary placeholder:text-text-dim focus:border-brand-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy || !draft.trim()}
              className="h-11 cursor-pointer rounded-md bg-brand-600 px-3 text-sm font-medium text-surface-950 disabled:opacity-50"
            >
              Send
            </button>
          </form>
          <button
            type="button"
            onClick={() => onClose("done")}
            className="self-end cursor-pointer rounded px-2 py-1 text-xs text-text-secondary hover:bg-surface-800 hover:text-text-primary"
          >
            Done
          </button>
          {error && <p className="text-xs text-status-error">Not sent: {error}</p>}
        </div>
      )}
    </li>
  );
}

/** The session's queue of what it tells you, beside its terminal (docs/guides/session-for-you.md). */
export function ForYouPane({ sessionId, readOnly }: { sessionId: string | null; readOnly?: boolean }) {
  const [items, setItems] = useState<ForYouItem[] | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!sessionId) return;
      const got = await getForYou(sessionId, signal);
      if (got && !signal?.aborted) setItems(got.items);
    },
    [sessionId],
  );

  // Callers key this pane by session, so a new session starts from an empty list.
  useEffect(() => {
    const ctrl = new AbortController();
    const first = setTimeout(() => void load(ctrl.signal), 0);
    const timer = setInterval(() => void load(ctrl.signal), POLL_MS);
    return () => {
      ctrl.abort();
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load]);

  if (!sessionId) return null;
  const drop = (postedAt: string) => setItems((list) => (list ?? []).filter((i) => i.posted_at !== postedAt));

  return (
    <div data-testid="for-you" className="flex-1 min-h-0 overflow-y-auto bg-surface-900 px-3 py-3 text-left">
      {items && items.length === 0 && <p className="text-xs text-text-secondary">Nothing from this session</p>}
      <ol className="flex flex-col gap-2.5">
        {(items ?? []).map((item) => (
          <Item
            key={item.posted_at}
            item={item}
            readOnly={readOnly}
            onAnswer={async (text) => {
              const err = await sendSessionMessage(sessionId, answerMessage(item.line, text));
              if (err) return err;
              await closeForYou(sessionId, item.posted_at, "answered");
              drop(item.posted_at);
              return null;
            }}
            onClose={(how) => {
              drop(item.posted_at);
              void closeForYou(sessionId, item.posted_at, how);
            }}
          />
        ))}
      </ol>
    </div>
  );
}
