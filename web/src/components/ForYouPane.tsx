import { useCallback, useId, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CodeXml, ChevronDown } from "lucide-react";
import { getForYouHtml, answerForYou, closeForYou, getForYou, type ForYouItem } from "../lib/api";
import { usePastedImages, withImagePaths } from "../lib/usePastedImages";
import { PastedImageChips } from "./PastedImageChips";
import { answerMessage } from "../lib/forYou";
import { clearForYouDraft, forYouDrafts, saveForYouDraft } from "../lib/forYouDrafts";
import { ago } from "../lib/forYouChart";
import { ForYouBody } from "./ForYouBody";

const POLL_MS = 3000;

const KIND: Record<ForYouItem["state"], { label: string; text: string; bg: string; border: string }> = {
  answer: { label: "Needs you", text: "text-status-error", bg: "bg-status-error", border: "border-l-status-error" },
  info: { label: "For you", text: "text-status-running", bg: "bg-status-running", border: "border-l-status-running" },
  done: { label: "Done", text: "text-text-dim", bg: "bg-status-idle", border: "border-l-status-idle" },
};
const ORDER: ForYouItem["state"][] = ["answer", "info", "done"];
/** A long For you or Done body folds past this height; a Needs you body always shows whole. */
const FOLD_PX = 480;

function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** The score as ten cells, so how much it matters reads at a glance. */
function ScoreMeter({ score, state }: { score: number; state: ForYouItem["state"] }) {
  const n = Math.max(0, Math.min(10, Math.round(score)));
  return (
    <span className="flex items-center gap-1.5" role="img" aria-label={`Priority ${n} of 10`}>
      <span className="flex gap-[2px]" aria-hidden>
        {Array.from({ length: 10 }, (_, i) => (
          <span key={i} className={`h-2.5 w-1 rounded-[1px] ${i < n ? KIND[state].bg : "bg-surface-700"}`} />
        ))}
      </span>
      <span className={`font-mono text-[11px] tabular-nums ${KIND[state].text}`} aria-hidden>
        {n}
      </span>
    </span>
  );
}

function Body({ text, foldable }: { text: string; foldable: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (foldable && ref.current) setTall(ref.current.scrollHeight > FOLD_PX + 40);
  }, [text, foldable]);
  const folded = tall && !open;
  return (
    <div>
      <div className="relative">
        <div
          ref={ref}
          data-testid="for-you-body"
          className={`acp-markdown acp-markdown-body break-words text-[13px] leading-relaxed text-text-secondary ${folded ? "overflow-hidden" : ""}`}
          style={folded ? { maxHeight: FOLD_PX } : undefined}
        >
          <ForYouBody text={text} />
        </div>
        {folded && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-surface-850 to-transparent"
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
}

function Interactive({ sessionId, revision, title }: { sessionId: string; revision: string; title: string }) {
  const id = useId();
  const [html, setHtml] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    void getForYouHtml(sessionId, revision, controller.signal).then((text) => {
      if (!controller.signal.aborted) setHtml(text);
    });
    return () => controller.abort();
  }, [sessionId, revision]);
  if (!html) return null;
  return (
    <section className="my-px overflow-hidden rounded-md border border-surface-700 bg-surface-900">
      <button
        type="button"
        aria-controls={id}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-[38px] w-full cursor-pointer items-center gap-2 bg-white/[.02] px-2.5 text-xs font-medium text-text-secondary hover:bg-surface-800 md:min-h-[34px] md:px-3"
      >
        <CodeXml size={15} aria-hidden />
        Interactive
        <span className="ml-auto font-normal">{open ? "Hide" : "Show"}</span>
        <ChevronDown size={14} aria-hidden className={`motion-safe:transition-transform ${open ? "" : "-rotate-90"}`} />
      </button>
      <div
        id={id}
        inert={!open}
        className={`grid motion-safe:transition-[grid-template-rows] motion-safe:duration-[240ms] motion-safe:ease-out ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}
      >
        <div className="min-h-0 overflow-hidden">
          <iframe
            title={title}
            src="/assets/for-you.html"
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            className={`block h-[260px] w-full border-0 border-t border-surface-700 ${open ? "" : "invisible"}`}
            onLoad={(event) => event.currentTarget.contentWindow?.postMessage(html, "*")}
          />
        </div>
      </div>
    </section>
  );
}

function Item({
  item,
  readOnly,
  gone,
  savedDraft,
  sessionId,
  now,
  onDraft,
  onAnswer,
  onClose,
}: {
  item: ForYouItem;
  readOnly?: boolean;
  /** The item left the queue while its box held a draft: it stays, for him to send or discard. */
  gone?: boolean;
  savedDraft: string;
  sessionId: string;
  now: number;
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
  const answers = needs || item.state === "info";
  const pasted = usePastedImages(sessionId);
  const answer = async (text: string) => {
    const message = withImagePaths(text, pasted.images);
    if (!message || busy || pasted.uploading) return;
    setBusy(true);
    const err = await onAnswer(message);
    setBusy(false);
    setError(err);
    if (!err) {
      setDraftState("");
      pasted.clear();
    }
  };
  return (
    <li
      data-testid="for-you-item"
      data-state={item.state}
      data-gone={gone ? "true" : undefined}
      className={`flex flex-col gap-2 rounded-lg border border-l-[3px] bg-surface-850/60 px-3.5 py-3 ${kind.border} ${needs ? "border-y-status-error/40 border-r-status-error/40" : "border-y-surface-700/60 border-r-surface-700/60"}`}
    >
      <div className="flex min-h-6 items-center gap-2.5">
        <span className="sr-only">{kind.label}</span>
        <ScoreMeter score={item.score} state={item.state} />
        {gone && (
          <span className="rounded border border-surface-600 px-1.5 font-mono text-[10px] uppercase tracking-wider text-text-dim">
            No longer open
          </span>
        )}

        <time dateTime={item.posted_at} title={timeOf(item.posted_at)} className="font-mono text-[11px] text-text-dim">
          {ago(item.posted_at, now)}
        </time>
        {!readOnly && !needs && (
          <button
            type="button"
            onClick={() => onClose("seen")}
            className="ml-auto cursor-pointer rounded-md border border-surface-700 px-2 py-0.5 text-xs text-text-secondary hover:border-surface-600 hover:bg-surface-800 hover:text-text-primary"
          >
            Seen
          </button>
        )}
      </div>
      <div className="break-words text-[14px] font-semibold leading-snug text-text-primary">{item.line}</div>
      {item.body && <Body text={item.body} foldable={!needs} />}
      {!gone && item.html_revision && (
        <Interactive key={item.html_revision} sessionId={sessionId} revision={item.html_revision} title={item.line} />
      )}
      {answers && !readOnly && (
        <div className="mt-1 flex flex-col gap-1.5">
          {(item.options ?? []).map((option) => (
            <button
              key={option}
              type="button"
              disabled={busy}
              onClick={() => void answer(option)}
              className="flex min-h-11 cursor-pointer items-center rounded-md border border-surface-600 bg-surface-900 px-3 py-2 text-left text-sm text-text-primary transition-colors hover:border-brand-600 hover:bg-brand-600/10 disabled:opacity-50"
            >
              <span className="min-w-0 break-words">{option}</span>
            </button>
          ))}
          <form
            className="flex items-end gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void answer(draft);
            }}
          >
            <div className="min-w-0 flex-1 rounded-md border border-surface-700 bg-surface-950 transition-colors duration-200 ease-out focus-within:border-brand-600">
              <PastedImageChips images={pasted.images} onRemove={pasted.remove} />
              <textarea
                ref={box}
                aria-label="Answer"
                onPaste={pasted.onPaste}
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
                className="block max-h-[33vh] min-h-11 w-full resize-none rounded-md bg-transparent px-3 py-2.5 leading-snug text-text-primary placeholder:text-text-dim focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={busy || pasted.uploading || !(draft.trim() || pasted.ready)}
              className="h-11 cursor-pointer rounded-md bg-brand-600 px-3 text-sm font-medium text-surface-950 disabled:opacity-50"
            >
              Send
            </button>
          </form>
          {needs && (
            <button
              type="button"
              onClick={() => onClose("done")}
              className="self-end cursor-pointer rounded px-2 py-1 text-xs text-text-secondary hover:bg-surface-800 hover:text-text-primary"
            >
              {gone ? "Discard" : "Done"}
            </button>
          )}
          {error && <p className="text-xs text-status-error">Not sent: {error}</p>}
        </div>
      )}
    </li>
  );
}

/** The session's queue of what it tells you, beside its terminal (docs/guides/session-for-you.md). */
export function ForYouPane({
  sessionId,
  readOnly,
  queued,
}: {
  sessionId: string | null;
  readOnly?: boolean;
  /** Messages held for this session until its terminal input is empty, answers from here included. */
  queued?: number;
}) {
  const [items, setItems] = useState<ForYouItem[] | null>(null);
  // Bumped when a kept draft is sent or discarded, so the list is read again.
  const [, setDraftsRead] = useState(0);
  // Read with each poll, so "5m ago" moves on without a clock of its own.
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!sessionId) return;
      const got = await getForYou(sessionId, signal);
      if (got && !signal?.aborted) {
        setItems(got.items);
        setNow(Date.now());
      }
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

  const sections = ORDER.map((state) => ({
    state,
    entries: shown.filter(({ item, gone: isGone }) => (isGone ? "answer" : item.state) === state),
  })).filter((s) => s.entries.length);

  return (
    <div data-testid="for-you" className="flex-1 min-h-0 overflow-y-auto bg-surface-900 px-3 pb-3 text-left">
      {!!queued && (
        <p data-testid="for-you-held" className="pt-3 text-xs text-status-waiting">
          {queued === 1 ? "1 message waits" : `${queued} messages wait`} until the terminal input is empty
        </p>
      )}
      {items && shown.length === 0 && <p className="pt-3 text-xs text-text-secondary">Nothing from this session</p>}
      {sections.map(({ state, entries }) => (
        <section key={state} data-testid="for-you-section" data-state={state} className="mt-3">
          <h3
            className={`mb-1.5 flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider ${KIND[state].text}`}
          >
            {KIND[state].label}
            <span className="rounded bg-surface-800 px-1.5 text-text-secondary">{entries.length}</span>
            <span aria-hidden className="h-px flex-1 bg-surface-800" />
          </h3>
          <ol className="flex flex-col gap-2.5">
            {entries.map(({ item, gone: isGone }) => (
              <Item
                key={item.posted_at}
                item={isGone ? { ...item, state: "answer" } : item}
                gone={isGone}
                readOnly={readOnly}
                savedDraft={draftOf(item.posted_at)}
                sessionId={sessionId}
                now={now}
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
        </section>
      ))}
    </div>
  );
}
