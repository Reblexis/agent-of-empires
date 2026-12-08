import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { answerForYou, closeForYou, getForYou, type ForYouItem } from "../lib/api";
import { answerMessage } from "../lib/forYou";
import { clearForYouDraft, forYouDrafts, saveForYouDraft } from "../lib/forYouDrafts";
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
  gone,
  savedDraft,
  onDraft,
  onAnswer,
  onClose,
}: {
  item: ForYouItem;
  readOnly?: boolean;
  /** The item left the queue while its box held a draft: it stays, for him to send or discard. */
  gone?: boolean;
  savedDraft: string;
  onDraft: (text: string) => void;
  onAnswer: (text: string) => Promise<string | null>;
  onClose: (how: "seen" | "done") => void;
}) {
  const [draft, setDraftState] = useState(savedDraft);
  const setDraft = (text: string) => {
    setDraftState(text);
    onDraft(text);
  };
  const box = useRef<HTMLTextAreaElement>(null);
  // The box grows with the answer, up to a third of the screen.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(44, el.scrollHeight + 2)}px`;
  }, [draft]);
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
    if (!err) setDraftState("");
  };
  return (
    <li
      data-testid="for-you-item"
      data-state={item.state}
      data-gone={gone ? "true" : undefined}
      className={`flex flex-col gap-1.5 rounded-lg border bg-surface-850/60 px-3.5 py-3 ${needs ? "border-status-error/50" : "border-surface-700/60"}`}
    >
      <div className="flex items-center gap-2">
        <span className={`font-mono text-[11px] uppercase tracking-wider ${kind.className}`}>
          {kind.label} · {item.score}
        </span>
        {gone && <span className="font-mono text-[11px] uppercase tracking-wider text-text-dim">No longer open</span>}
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
            className="flex items-end gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void answer(draft);
            }}
          >
            <textarea
              ref={box}
              aria-label="Answer"
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void answer(draft);
                }
              }}
              placeholder={item.options?.length ? "Or say what to change" : "Answer"}
              style={{ fontSize: "16px" }}
              className="max-h-[33vh] min-h-11 min-w-0 flex-1 resize-none rounded-md border border-surface-700 bg-surface-950 px-3 py-2.5 leading-snug text-text-primary placeholder:text-text-dim focus:border-brand-600 focus:outline-none"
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
            {gone ? "Discard" : "Done"}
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
  // Bumped when a kept draft is sent or discarded, so the list is read again.
  const [, setDraftsRead] = useState(0);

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
  const drop = (postedAt: string) => {
    clearForYouDraft(sessionId, postedAt);
    setItems((list) => (list ?? []).filter((i) => i.posted_at !== postedAt));
    setDraftsRead((n) => n + 1);
  };
  const drafts = readOnly ? [] : forYouDrafts(sessionId);
  const draftOf = (postedAt: string) => drafts.find((d) => d.item.posted_at === postedAt)?.text ?? "";
  // An item that left the queue while its box held a draft stays, first, until he sends or discards it.
  const open = new Set((items ?? []).map((i) => i.posted_at));
  const gone = items ? drafts.filter((d) => !open.has(d.item.posted_at)).map((d) => d.item) : [];
  const shown = [
    ...gone.map((item) => ({ item, gone: true })),
    ...(items ?? []).map((item) => ({ item, gone: false })),
  ];

  return (
    <div data-testid="for-you" className="flex-1 min-h-0 overflow-y-auto bg-surface-900 px-3 py-3 text-left">
      {items && shown.length === 0 && <p className="text-xs text-text-secondary">Nothing from this session</p>}
      <ol className="flex flex-col gap-2.5">
        {shown.map(({ item, gone: isGone }) => (
          <Item
            key={item.posted_at}
            item={isGone ? { ...item, state: "answer" } : item}
            gone={isGone}
            readOnly={readOnly}
            savedDraft={draftOf(item.posted_at)}
            onDraft={(text) => saveForYouDraft(sessionId, item, text)}
            onAnswer={async (text) => {
              const err = await answerForYou(sessionId, item.posted_at, answerMessage(item.line, text));
              if (err) return err;
              drop(item.posted_at);
              return null;
            }}
            onClose={(how) => {
              drop(item.posted_at);
              if (!isGone) void closeForYou(sessionId, item.posted_at, how);
            }}
          />
        ))}
      </ol>
    </div>
  );
}
