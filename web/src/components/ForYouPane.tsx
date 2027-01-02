import {
  memo,
  type ReactElement,
  type RefObject,
  startTransition,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AppWindow, CodeXml, Maximize2, Minimize2, Minus, Plus, SlidersHorizontal } from "lucide-react";
import {
  getForYouHtml,
  checkForYouReceipt,
  type ReplyReceipt,
  closeForYou,
  getGlobalForYou,
  type GlobalForYouItem,
  type ForYouItem,
  type ForAgentQueue,
} from "../lib/api";
import { usePastedImages, withImagePaths } from "../lib/usePastedImages";
import { PastedImageChips } from "./PastedImageChips";
import { MissingInputNotice, OverdueNotice } from "./QueuedMessagesBand";
import { collectForm, hasReplyForm, reviewForm, formDraftKey, readFormDraft, saveFormDraft } from "../lib/forYouForm";
import { answerMessage, documentPath } from "../lib/forYou";
import { ForYouCompose, PictureButton } from "./ForYouCompose";
import { DocumentFrame } from "./ForYouDocument";
import { SentMarker, SentRowView, type SentRow } from "./SentMarker";
import { assistantOf, loadWriteDraft, saveWriteDraft, writeTargets, type ForYouMessage } from "../lib/forYouMessages";
import { enqueue, onDelivered, type Taken, type Waiting } from "../lib/waitingQueue";
import { waitingRow } from "../lib/waitingRow";
import { useWaiting } from "../hooks/useWaiting";
import { submissionId } from "../hooks/useFollowUps";
import { useIsCoarsePointer } from "../hooks/useIsCoarsePointer";
import { useMobileKeyboard } from "../hooks/useMobileKeyboard";
import { clearForYouDraft, forYouDrafts, saveForYouDraft } from "../lib/forYouDrafts";
import { requestOpenSession } from "../lib/sessionRoute";
import { safeGetItem, safeSetItem } from "../lib/safeStorage";
import { firstOrKept, keepList } from "../lib/lastKnown";
import { reportError } from "../lib/toastBus";
import { ago } from "../lib/forYouChart";
import { ForYouBody } from "./ForYouBody";
import { ForAgentLane } from "./ForAgentLane";
import { useForAgent } from "../lib/useForAgent";

const POLL_MS = 3000;
const ALL_OPEN_KEY = "aoe.forYouAllOpen";
// Global is hidden until this browser flag is "1". Spec: docs/guides/session-for-you.md.
const GLOBAL_KEY = "aoe.forYouGlobal";
const DISMISSED_KEY = "aoe.forYouSentDismissed";
const NO_ROOM = "This device has no room to keep it";

/** The selected session's queue and its agents' queues: children by parent, and sessions it sent an item to. */
function scopedQueues(
  queues: ForAgentQueue[] | null,
  sessionId: string | null,
  sessions: readonly { id: string; parent_session_id?: string | null }[] | undefined,
) {
  if (!queues || sessionId === null) return queues;
  const children = new Set(sessions?.filter((s) => s.parent_session_id === sessionId).map((s) => s.id));
  return queues.filter(
    (q) =>
      q.session_id === sessionId ||
      children.has(q.session_id) ||
      [...q.items, ...q.handled].some((item) => item.from_id === sessionId),
  );
}

const KIND: Record<ForYouItem["state"], { label: string; text: string; bg: string; border: string }> = {
  answer: { label: "Needs you", text: "text-status-error", bg: "bg-status-error", border: "border-l-status-error" },
  info: { label: "For you", text: "text-status-running", bg: "bg-status-running", border: "border-l-status-running" },
  done: { label: "Done", text: "text-text-dim", bg: "bg-status-idle", border: "border-l-status-idle" },
};
const ORDER: ForYouItem["state"][] = ["answer", "info", "done"];
/** A long For you or Done body folds past this height; a Needs you body always shows whole. */
const FOLD_PX = 480;

const clock = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });

function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : clock.format(d);
}

const Body = memo(function Body({ text, foldable }: { text: string; foldable: boolean }) {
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
          className={`acp-markdown acp-markdown-body break-words text-[13px] leading-relaxed text-text-secondary max-[659px]:text-base max-[659px]:leading-6 max-[659px]:text-text-primary ${folded ? "overflow-hidden" : ""}`}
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
});

/** The document folds past this share of the queue's height. */
const DOC_SHARE = 0.7;

function Interactive({
  draftKey,
  formAction,
  frame,
  html,
  title,
  hidden,
  maximized,
  onMaximized,
  opener,
}: {
  draftKey?: string;
  formAction: ReactElement | null;
  frame: RefObject<HTMLIFrameElement | null>;
  html: string;
  title: string;
  /** Kept mounted but out of view, so a collapsed row keeps its document's state. */
  hidden?: boolean;
  maximized: boolean;
  onMaximized: (full: boolean) => void;
  /** The card header's maximize button, which takes focus back on restore. */
  opener: RefObject<HTMLButtonElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  const restoreButton = useRef<HTMLButtonElement>(null);
  const [zoom, setZoom] = useState(100);
  const [height, setHeight] = useState<number | null>(null);
  const [cap, setCap] = useState(480);
  const [edited, setEdited] = useState(false);
  const [all, setAll] = useState(true);

  // Moving the iframe into a portal would reload it. Promote the same dialog
  // to the browser's top layer and reserve its inline space while it's there.
  useLayoutEffect(() => {
    const panel = dialog.current;
    if (!panel || panel.matches(":modal") === maximized) return;
    panel.close();
    if (maximized) panel.showModal();
    else panel.show();
    setZoom(100);
    if (maximized) restoreButton.current?.focus({ preventScroll: true });
    else opener.current?.focus({ preventScroll: true });
  }, [maximized, opener]);
  // Leave the top layer before the reserved inline space goes, so the queue keeps its scroll position.
  const restoreRef = useRef(() => {});
  useLayoutEffect(() => {
    restoreRef.current = () => {
      const panel = dialog.current;
      if (panel?.matches(":modal")) {
        panel.close();
        panel.show();
        setZoom(100);
        opener.current?.focus({ preventScroll: true });
      }
      onMaximized(false);
    };
  });

  useEffect(() => {
    function listen(event: MessageEvent) {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      if (draftKey && event.data === "aoe-load-draft-v1" && event.ports.length === 1) {
        const saved = readFormDraft(draftKey);
        if (saved) setEdited(true);
        event.ports[0]!.postMessage(saved);
        event.ports[0]!.close();
      } else if (draftKey && event.data?.type === "aoe-local-draft-v1") {
        setEdited(true);
        saveFormDraft(draftKey, event.data.rows);
      } else if (event.data === "restore-preview") restoreRef.current();
      // Full screen reflows the document; its inline height stays as reserved until restore.
      else if (dialog.current?.matches(":modal")) return;
      else if (event.data && typeof event.data === "object" && Number.isFinite(event.data.previewHeight)) {
        setHeight(Math.max(40, Math.min(event.data.previewHeight as number, 20000)));
      }
    }
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [draftKey, frame, onMaximized]);

  useLayoutEffect(() => {
    const pane = dialog.current?.closest("[data-for-you-scroll]");
    if (pane) setCap(Math.max(160, Math.round(pane.clientHeight * DOC_SHARE)));
  }, [hidden]);

  const own = height ?? 260;
  const folds = own > cap;
  const inline = folds && !all ? cap : own;
  return (
    <div className={hidden ? "hidden" : ""} style={maximized ? { height: inline + 2 } : undefined}>
      <dialog
        open
        ref={dialog}
        role={maximized ? "dialog" : "group"}
        aria-label={title}
        onCancel={(event) => {
          event.preventDefault();
          restoreRef.current();
        }}
        // The browser may close the modal itself (Back without fresh activation
        // skips cancel). Our own close() is always followed by show(), so a
        // still-closed dialog here was closed by the browser: bring it back inline.
        onClose={() => {
          if (!dialog.current!.open) {
            dialog.current!.show();
            setZoom(100);
            opener.current?.focus({ preventScroll: true });
            onMaximized(false);
          }
        }}
        className={`m-0 flex w-full [&:not([open])]:hidden max-w-none flex-col overflow-hidden p-0 text-text-secondary ${maximized ? "fixed inset-0 h-dvh max-h-none border-0 bg-surface-900 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]" : "static relative rounded-md bg-transparent"}`}
      >
        {maximized && (
          <header className="flex h-10 shrink-0 items-center gap-2 bg-white/[.02] text-xs font-medium">
            <span className="min-w-0 flex-1 truncate px-3 max-[370px]:hidden">{title}</span>
            <div className="ml-auto flex h-full shrink-0 items-stretch [&>button]:cursor-pointer [&>button]:px-3 [&>button:enabled:hover]:bg-surface-800 [&>button:disabled]:opacity-40">
              <button type="button" aria-label="Zoom out" disabled={zoom <= 50} onClick={() => setZoom(zoom - 25)}>
                <Minus size={16} aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Reset zoom"
                title="Reset zoom"
                className="font-mono"
                onClick={() => setZoom(100)}
              >
                {zoom}%
              </button>
              <button type="button" aria-label="Zoom in" disabled={zoom >= 300} onClick={() => setZoom(zoom + 25)}>
                <Plus size={16} aria-hidden />
              </button>
            </div>
            <button
              type="button"
              ref={restoreButton}
              aria-label="Restore preview"
              title="Restore preview"
              onClick={() => restoreRef.current()}
              className="flex h-full cursor-pointer items-center gap-2 border-l border-surface-700 px-3 hover:bg-surface-800 hover:text-text-primary"
            >
              <Minimize2 size={16} aria-hidden />
              Restore
            </button>
          </header>
        )}
        <div className={maximized ? "grid min-h-0 flex-1 grid-rows-[1fr]" : "relative"}>
          <div
            className={
              zoom > 100 ? "min-h-0 min-w-0 overflow-auto overscroll-contain" : "min-h-0 min-w-0 overflow-hidden"
            }
          >
            <DocumentFrame
              html={html}
              title={title}
              frame={frame}
              className={maximized ? "h-full" : ""}
              style={
                maximized
                  ? zoom === 100
                    ? undefined
                    : {
                        transform: `scale(${zoom / 100})`,
                        transformOrigin: "top left",
                        // Give a reduced document enough layout space to fill the viewer.
                        width: zoom < 100 ? `${10000 / zoom}%` : undefined,
                        height: zoom < 100 ? `${10000 / zoom}%` : undefined,
                      }
                  : { height: inline }
              }
            />
          </div>
          {!maximized && folds && !all && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-surface-850 to-transparent"
            />
          )}
        </div>
        {maximized && edited && formAction}
      </dialog>
      {!maximized && edited && formAction}
      {!maximized && folds && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="mt-1 cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11px] text-text-secondary hover:bg-surface-800 hover:text-text-primary"
        >
          {all ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  );
}

function Item({
  item,
  readOnly,
  gone,
  savedDraft,
  global,
  order,
  now,
  onDraft,
  onAnswer,
  onClose,
  compact,
  onOpen,
}: {
  item: GlobalForYouItem;
  readOnly?: boolean;
  /** The item left the queue while its box held a draft: it stays, for him to send or discard. */
  gone?: boolean;
  savedDraft: string;
  global: boolean;
  order?: number;
  now: number;
  onDraft: (text: string) => void;
  onAnswer: (text: string, revision?: string) => Promise<string | null>;
  onClose: (how: "seen" | "done") => Promise<string | null>;
  /** A Global row: two lines until he opens it. */
  compact?: boolean;
  onOpen?: () => void;
}) {
  const sessionId = item.session_id;
  const opener = useRef<HTMLButtonElement>(null);
  const [maximized, setMaximized] = useState(false);
  const [html, setHtml] = useState<{ revision: string; text: string | null } | null>(null);
  // A document mounts once its card is first open, then keeps its state while the card folds to a row.
  const [shown, setShown] = useState(!compact);
  if (!compact && !shown) setShown(true);
  const revision = !gone && shown ? item.html_revision : null;
  useEffect(() => {
    if (!revision) return;
    const controller = new AbortController();
    void getForYouHtml(sessionId, revision, controller.signal).then((text) => {
      if (!controller.signal.aborted) setHtml({ revision, text });
    });
    return () => controller.abort();
  }, [sessionId, revision]);
  const docHtml = html && revision === html.revision ? html.text : null;
  const frame = useRef<HTMLIFrameElement>(null);
  const loading = !!revision && revision !== html?.revision;
  const form = !!docHtml && hasReplyForm(docHtml);
  const submitting = useRef(false);
  const score = global ? item.global_score : item.score;
  const [draft, setDraftState] = useState(savedDraft);
  const setDraft = (text: string) => {
    setDraftState(text);
    onDraft(text);
  };
  const box = useRef<HTMLTextAreaElement>(null);
  const coarse = useIsCoarsePointer();
  // The box grows with the answer, up to a third of the screen.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // Reading scrollHeight after a style write forces layout for every empty card.
    if (!draft) {
      el.style.height = "";
      return;
    }
    el.style.height = "auto";
    el.style.height = `${Math.max(44, el.scrollHeight + 2)}px`;
  }, [draft, order]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const kind = KIND[item.state];
  const needs = item.state === "answer";
  const answers = needs || item.state === "info";
  const pasted = usePastedImages(sessionId);
  const close = async (how: "seen" | "done") => {
    if (busy) return;
    setBusy(true);
    setError(await onClose(how));
    setBusy(false);
  };
  const answer = async (text: string) => {
    let message = withImagePaths(text, pasted.images);
    const attachment = form ? revision : null;
    if (loading || (!message && !attachment) || busy || submitting.current || pasted.uploading) return;
    submitting.current = true;
    setBusy(true);
    try {
      if (attachment) {
        const viewer = frame.current?.contentWindow;
        if (!viewer) throw new Error("Form unavailable. Nothing sent.");
        const fields = await collectForm(viewer);
        if (frame.current?.contentWindow !== viewer || !reviewForm(item.line, message, fields)) return;
        message = [message, "AoE form v1: " + JSON.stringify({ revision: attachment, fields })]
          .filter(Boolean)
          .join("\n");
      }
      const err = attachment ? await onAnswer(message, attachment) : await onAnswer(message);
      setError(err);
      if (!err) {
        setDraftState("");
        pasted.clear();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Form unavailable. Nothing sent.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  const doc = docHtml ? (
    <Interactive
      formAction={
        form && answers && !readOnly ? (
          <div className="sticky bottom-0 flex shrink-0 items-center justify-between gap-2 bg-surface-850 py-1 text-xs text-text-primary">
            <span role="status">{error ? error : "Unsent changes"}</span>
            <button
              type="button"
              aria-label="Send form"
              disabled={busy || pasted.uploading}
              onClick={() => void answer(draft)}
              className="h-11 cursor-pointer rounded-md bg-brand-600 px-3 text-sm font-medium text-surface-950 disabled:opacity-50"
            >
              Send
            </button>
          </div>
        ) : null
      }
      draftKey={form && revision && !readOnly ? formDraftKey(sessionId, item.posted_at, revision) : undefined}
      frame={frame}
      key={revision}
      html={docHtml}
      title={item.line}
      hidden={compact}
      maximized={maximized}
      onMaximized={setMaximized}
      opener={opener}
    />
  ) : null;
  if (compact)
    return (
      <li
        data-testid="for-you-item"
        data-compact="true"
        style={{ order, display: order === undefined ? "none" : undefined }}
        data-state={item.state}
        className={`rounded-md border-l-[3px] bg-surface-850/60 ${kind.border}`}
      >
        <button
          type="button"
          aria-expanded={false}
          onClick={onOpen}
          className="flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-3 py-1.5 text-left hover:bg-surface-800"
        >
          <span className="flex w-full items-center gap-1.5 whitespace-nowrap font-mono text-[11px] text-text-dim">
            <span className="sr-only">{kind.label}</span>
            <span className={`text-xs ${kind.text}`}>{score}</span>
            <span className="truncate text-text-secondary">{item.session_title}</span>
            {item.n > 0 && <span>#{item.n}</span>}
            {item.html_revision && <CodeXml size={12} role="img" aria-label="Has a document" />}
            {draft && <span className="text-status-waiting">Draft</span>}
            <time dateTime={item.posted_at} title={timeOf(item.posted_at)} className="ml-auto">
              {ago(item.posted_at, now)}
            </time>
          </span>
          <span className="w-full truncate text-[13px] text-text-primary">{item.line}</span>
        </button>
        {doc}
      </li>
    );
  return (
    <li
      data-testid="for-you-item"
      style={{ order, display: order === undefined ? "none" : undefined }}
      data-state={item.state}
      data-gone={gone ? "true" : undefined}
      data-card={identity(item)}
      className={`flex flex-col gap-2 rounded-lg border border-l-[3px] bg-surface-850/60 px-3.5 py-3 ${kind.border} ${needs ? "border-y-status-error/40 border-r-status-error/40" : "border-y-surface-700/60 border-r-surface-700/60"}`}
    >
      <div className="sticky top-0 z-[1] -mx-3.5 -mt-3 flex min-h-6 items-center gap-1.5 whitespace-nowrap rounded-t-lg bg-surface-850 px-3.5 pt-3 pb-1">
        <span className="sr-only">{kind.label}</span>
        <a
          href={`/session/${encodeURIComponent(sessionId)}`}
          title={item.session_title}
          onClick={(e) => {
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
              e.preventDefault();
              requestOpenSession(sessionId);
            }
          }}
          className={`truncate font-mono text-xs text-text-secondary hover:underline ${global ? "" : "max-[659px]:hidden"}`}
        >
          {item.session_title}
        </a>
        {item.n > 0 && <span className="font-mono text-[11px] text-text-dim">#{item.n}</span>}
        <span className="ml-auto flex items-center gap-1">
          {score !== item.score && (
            <SlidersHorizontal
              size={12}
              role="img"
              aria-label={`Daily goals changed global priority from ${item.score} to ${score}`}
            />
          )}
          <span aria-hidden className="hidden min-[361px]:flex gap-0.5">
            {Array.from({ length: 10 }, (_, i) => (
              <span key={i} className={`h-2.5 w-0.5 rounded-[1px] ${i < score ? kind.bg : "bg-surface-700"}`} />
            ))}
          </span>
          <span className={`font-mono text-xs ${kind.text}`} role="img" aria-label={`Priority ${score} of 10`}>
            {score}
          </span>
        </span>
        {gone && (
          <span className="rounded border border-surface-600 px-1.5 font-mono text-[10px] uppercase tracking-wider text-text-dim">
            No longer open
          </span>
        )}

        <time dateTime={item.posted_at} title={timeOf(item.posted_at)} className="font-mono text-[11px] text-text-dim">
          {ago(item.posted_at, now)}
        </time>
        {docHtml && revision && (
          <a
            href={documentPath(sessionId, revision)}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open in its own window"
            title="Open in its own window"
            onClick={(e) => {
              // On a computer a window of its own; with a modifier key or on a phone, the browser's tab.
              if (coarse || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              window.open(e.currentTarget.href, "_blank", "popup,noopener,noreferrer,width=1200,height=850");
            }}
            className="cursor-pointer rounded p-1 text-text-secondary hover:bg-surface-800 hover:text-text-primary"
          >
            <AppWindow size={14} aria-hidden />
          </a>
        )}
        {docHtml && (
          <button
            type="button"
            ref={opener}
            aria-label="Maximize preview"
            title="Maximize preview"
            onClick={() => setMaximized(true)}
            className="cursor-pointer rounded p-1 text-text-secondary hover:bg-surface-800 hover:text-text-primary"
          >
            <Maximize2 size={14} aria-hidden />
          </button>
        )}
        {!readOnly && !needs && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void close("seen")}
            className="cursor-pointer rounded-md border border-surface-700 px-2 py-0.5 text-xs text-text-secondary hover:border-surface-600 hover:bg-surface-800 hover:text-text-primary"
          >
            Seen
          </button>
        )}
      </div>
      {item.re && (
        <blockquote
          data-testid="for-you-re"
          className="border-l-2 border-surface-600 pl-2.5 text-[13px] text-text-secondary max-[659px]:text-[15px]"
        >
          <span className="line-clamp-3 whitespace-pre-wrap break-words">{item.re.text}</span>
        </blockquote>
      )}
      <div className="break-words text-[14px] font-semibold leading-snug text-text-primary max-[659px]:text-[19px]">
        {item.line}
      </div>
      {item.body && <Body text={item.body} foldable={!needs || !!item.html_revision} />}
      {doc}
      {answers && !readOnly && (
        <div className="mt-1 flex flex-col gap-1.5">
          {(item.options ?? []).map((option) => (
            <button
              key={option}
              type="button"
              disabled={loading || busy || pasted.uploading}
              onClick={() => void answer(option)}
              className="flex min-h-11 cursor-pointer items-center rounded-md border border-surface-600 bg-surface-900 px-3 py-2 text-left text-sm text-text-primary transition-colors max-[659px]:text-[15px] hover:border-brand-600 hover:bg-brand-600/10 disabled:opacity-50"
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
              <div className="flex items-end">
                <PictureButton onFiles={pasted.add} disabled={busy} />
                <textarea
                  ref={box}
                  disabled={busy}
                  aria-label="Answer"
                  onPaste={pasted.onPaste}
                  rows={1}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !coarse) {
                      e.preventDefault();
                      void answer(draft);
                    }
                  }}
                  placeholder={item.options?.length ? "Or say what to change" : "Answer"}
                  style={{ fontSize: "16px" }}
                  className="block max-h-[33vh] min-h-11 min-w-0 flex-1 resize-none rounded-md bg-transparent py-2.5 pr-3 leading-snug text-text-primary placeholder:text-text-dim focus:outline-none"
                />
              </div>
            </div>
            <button
              type="submit"
              onPointerDown={(e) => e.preventDefault()}
              disabled={loading || busy || pasted.uploading || !(form || draft.trim() || pasted.ready)}
              className="h-11 cursor-pointer rounded-md bg-brand-600 px-3 text-sm font-medium text-surface-950 disabled:opacity-50"
            >
              Send
            </button>
          </form>
          {needs && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void close("done")}
              className="self-end cursor-pointer rounded px-2 py-1 text-xs text-text-secondary hover:bg-surface-800 hover:text-text-primary"
            >
              {gone ? "Discard" : "Done"}
            </button>
          )}
        </div>
      )}
      {error && !readOnly && (
        <p role="alert" className="text-xs text-status-error">
          {error.startsWith("Delivery unknown") ? error : `Not sent: ${error}`}
        </p>
      )}
    </li>
  );
}

const isField = (el: EventTarget): el is HTMLElement =>
  el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;

function identity(item: GlobalForYouItem) {
  return item.session_id + ":" + item.posted_at;
}

// Keep the same keyed children while adding cards so typing can interrupt a long initial render.
// A lane change or fresh snapshot must show its full order without dropping an already mounted draft.
function InitialCards({
  children,
  snapshot,
  view,
  lead,
}: {
  children: ReactElement[];
  snapshot: GlobalForYouItem[] | null;
  view: string;
  lead: (key: string) => boolean;
}) {
  const batch = 12;
  const [initial, setInitial] = useState(() => (children.length > batch ? { snapshot, view } : null));
  const [limit, setLimit] = useState(batch);
  const loading = initial && initial.snapshot === snapshot && initial.view === view;
  if (initial && !loading) setInitial(null);
  const total = children.length;
  useEffect(() => {
    if (!initial) return;
    const frame = requestAnimationFrame(() => {
      startTransition(() => {
        if (limit + batch >= total) setInitial(null);
        else setLimit(limit + batch);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [initial, limit, total]);
  if (!loading) return children;
  // The open lane's cards mount first. Array order stays fixed, so no mounted card moves.
  const keys = children.map((child) => String(child.key));
  const first = new Set([...keys.filter(lead), ...keys.filter((key) => !lead(key))].slice(0, limit));
  return children.filter((child) => first.has(String(child.key)));
}

type Receipt = ReplyReceipt & { owner: string; title: string; n: number; posted: string; time: string; text?: string };
/** `sent` was typed into the terminal and `received` is in the thread: both are delivered, and nothing follows. */
const RECEIPT_STATE = { queued: "queued", received: "delivered", sent: "delivered", unknown: "unknown" } as const;
const DAY_MS = 24 * 60 * 60 * 1000;

function loadReceipts(key: string): Receipt[] {
  try {
    const rows = JSON.parse(safeGetItem(key) ?? "[]") as Receipt[];
    const seen = new Set<string>();
    return rows.filter(
      (r) =>
        r &&
        Object.hasOwn(RECEIPT_STATE, r.stage) &&
        typeof r.owner === "string" &&
        typeof r.title === "string" &&
        typeof r.posted === "string" &&
        typeof r.time === "string" &&
        typeof r.n === "number" &&
        (!r.digest || typeof r.digest === "string") &&
        (RECEIPT_STATE[r.stage] !== "delivered" || Date.now() - Date.parse(r.time) < DAY_MS) &&
        !seen.has(receiptId(r)) &&
        seen.add(receiptId(r)),
    );
  } catch {
    return [];
  }
}

function receiptId(r: Receipt) {
  return JSON.stringify([r.owner, r.posted, r.digest, r.time]);
}

const retryDelays = [1000, 4000, 10000, 20000, 45000, 90000, 300000];

/** Follows the answers on their way, one check at a time, until each is delivered. */
function useReceiptChecks(scope: string, rows: Receipt[], change: (apply: (rows: Receipt[]) => Receipt[]) => void) {
  const [checking, setChecking] = useState<string | null>(null);
  const availableAt = useRef(0);
  const schedule = useRef(new Map<string, { attempt: number; due: number }>());
  /** The profile on screen; `null` once the pane is gone. A late result of another one is dropped. */
  const live = useRef<string | null>(null);
  useLayoutEffect(() => {
    live.current = scope;
    return () => {
      live.current = null;
    };
  }, [scope]);

  async function check(r: Receipt) {
    const id = receiptId(r);
    if (availableAt.current === Infinity) return;
    availableAt.current = Infinity;
    setChecking(id);
    const stage = await checkForYouReceipt(r.owner, r.posted, r.digest ?? "none").catch(() => "unknown" as const);
    if (live.current === null) return;
    availableAt.current = Date.now() + 1000;
    setChecking(null);
    if (live.current !== scope) return;
    change((current) =>
      current.map((row) =>
        receiptId(row) === id && RECEIPT_STATE[row.stage] !== "delivered" ? { ...row, stage } : row,
      ),
    );
  }

  // Keep deadlines through queue rerenders and tab switches. Only the earliest
  // visible receipt owns a timer, and the next waits for its lookup to finish.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function plan() {
      clearTimeout(timer);
      if (document.hidden || checking) return;
      let next: Receipt | undefined;
      let earliest = Infinity;
      const now = Date.now();
      for (const row of rows) {
        if (RECEIPT_STATE[row.stage] === "delivered") continue;
        const id = receiptId(row);
        const entry = schedule.current.get(id) ?? { attempt: 0, due: now + retryDelays[0]! };
        schedule.current.set(id, entry);
        if (entry.due < earliest) {
          next = row;
          earliest = entry.due;
        }
      }
      if (!next) return;
      const target = next;
      timer = setTimeout(
        () => {
          if (document.hidden || availableAt.current > Date.now()) return;
          const entry = schedule.current.get(receiptId(target))!;
          entry.due = Date.now() + (retryDelays[++entry.attempt] ?? retryDelays.at(-1)!);
          void check(target);
        },
        Math.max(earliest, availableAt.current) - now,
      );
    }
    function resume() {
      if (!document.hidden) schedule.current.clear();
      plan();
    }
    plan();
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  });

  return { checking, check };
}

export function ForYouPane({
  sessionId,
  readOnly,
  queued,
  inputMissing,
  overdue,
  onInspectQueue,
  sessions,
  profile,
}: {
  profile?: string;
  sessions?: readonly {
    id: string;
    title?: string;
    profile: string;
    parent_session_id?: string | null;
    archived_at?: string | null;
    trashed_at?: string | null;
    hidden_at?: string | null;
  }[];
  sessionId: string | null;
  readOnly?: boolean;
  queued?: number;
  inputMissing?: boolean;
  overdue?: boolean;
  onInspectQueue?: () => void;
}) {
  const [allItems, setItems] = useState<GlobalForYouItem[] | null>(null);
  const waiting = useWaiting();
  // An answered card is gone at once; it comes back only when the server refuses the answer.
  const answered = new Set(
    waiting.rows.filter((r) => r.card && r.state === "waiting").map((r) => r.session_id + ":" + r.card!.posted_at),
  );
  const items = allItems && answered.size ? allItems.filter((i) => !answered.has(identity(i))) : allItems;
  // Until a lane is picked, This session opens first; Global only while no session is selected.
  const [lane, setGlobal] = useState<boolean | null>(null);
  const [showGlobal] = useState(() => safeGetItem(GLOBAL_KEY) === "1");
  const global = showGlobal && (lane ?? sessionId === null);
  const [agents, setAgents] = useState(false);
  const told = useForAgent();
  const agentQueues = scopedQueues(told.queues, sessionId, sessions);
  const [now, setNow] = useState(() => Date.now());
  const [failed, setFailed] = useState(false);
  const receiptKey = "aoe.forYouReceipts." + (profile ?? "");
  const [saved, setSaved] = useState(() => ({ key: receiptKey, rows: loadReceipts(receiptKey) }));
  const receipts = saved.key === receiptKey ? saved.rows : loadReceipts(receiptKey);
  const changeReceipts = (apply: (rows: Receipt[]) => Receipt[]) => {
    const rows = apply(safeGetItem(receiptKey) === null ? receipts : loadReceipts(receiptKey));
    safeSetItem(receiptKey, JSON.stringify(rows));
    setSaved({ key: receiptKey, rows });
  };
  const shownReceipts = receipts.filter((r) => global || r.owner === sessionId);
  const { checking, check } = useReceiptChecks(receiptKey, shownReceipts, changeReceipts);
  const coarse = useIsCoarsePointer();
  const { keyboardHeight, keyboardOpen } = useMobileKeyboard();
  const [messages, setMessages] = useState<ForYouMessage[]>([]);
  /** Taken by the server and not yet in its list, so a message never blinks out in between. */
  const [taken, setTaken] = useState<Waiting[]>([]);
  const [composeKey, setComposeKey] = useState(0);
  const [dismissed, setDismissed] = useState(() => new Set((safeGetItem(DISMISSED_KEY) ?? "").split(",")));
  // While he writes in a card on a touch screen, that box is the only one.
  const [answering, setAnswering] = useState(false);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(leaving.current), []);
  const targets = writeTargets(sessions ?? [], profile, sessionId);
  const to = sessionId ?? assistantOf(targets)?.id;
  const refreshNow = useRef(() => {});
  const version = useRef(0);
  const scroll = useRef<HTMLDivElement>(null);
  const offsets = useRef(new Map<string, number>());
  const view = agents ? "agents" : global ? "global" : "local:" + sessionId;
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = offsets.current.get(view) ?? 0;
  }, [view]);

  useEffect(() => {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let first = true;
    let known = false;
    async function refresh() {
      const start = version.current;
      const answer = getGlobalForYou(ctrl.signal);
      if (first) {
        first = false;
        void firstOrKept("for-you", answer, (old) => {
          if (ctrl.signal.aborted || known) return;
          setItems(old.items);
          setMessages(old.messages ?? []);
        });
      }
      const response = await answer;
      if (ctrl.signal.aborted) return;
      if (start === version.current) {
        setFailed(!response);
        if (response) {
          known = true;
          keepList("for-you", response);
          setItems(response.items);
          setMessages(response.messages ?? []);
          const listed = new Set(response.messages?.map((m) => m.id));
          setTaken((rows) => (rows.some((r) => listed.has(r.id)) ? rows.filter((r) => !listed.has(r.id)) : rows));
          setNow(Date.now());
        }
      }
      timer = setTimeout(() => void refresh(), POLL_MS);
    }
    refreshNow.current = () => {
      clearTimeout(timer);
      void refresh();
    };
    void refresh();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, []);

  const local = (items ?? []).filter((i) => i.session_id === sessionId);
  const open = new Set(items?.map(identity));
  const owners = new Set(items?.map((i) => i.session_id));
  for (const session of sessions ?? []) if (session.profile === profile) owners.add(session.id);
  if (!sessions && sessionId) owners.add(sessionId);
  const drafts = new Map<string, string>();
  const gone: GlobalForYouItem[] = [];
  if (items && !readOnly) {
    for (const draft of forYouDrafts(owners)) {
      const owner = draft.owner;
      const item = { session_title: owner, n: 0, global_score: draft.item.score, ...draft.item, session_id: owner };
      drafts.set(identity(item), draft.text);
      if (!open.has(identity(item))) gone.push(item);
    }
  }
  const localOrder = local.sort(
    (a, b) =>
      ORDER.indexOf(a.state) - ORDER.indexOf(b.state) ||
      b.score - a.score ||
      Date.parse(b.posted_at) - Date.parse(a.posted_at),
  );
  const visible = [
    ...gone.filter((i) => global || i.session_id === sessionId),
    ...(global ? (items ?? []) : localOrder),
  ];
  // Moving iframe nodes resets their documents. Change the visual order inside one list.
  const positions = new Map(visible.map((i, index) => [identity(i), index * 2 + 1]));
  // Global is rows with one open card; answering or closing it opens the one after it.
  const [allOpen, setAllOpen] = useState(() => safeGetItem(ALL_OPEN_KEY) === "1");
  const [opened, setOpened] = useState<{ key: string; at: number } | null>(null);
  const visibleKeys = visible.map(identity);
  const expanded =
    opened && visibleKeys.includes(opened.key)
      ? opened.key
      : visibleKeys[Math.min(opened?.at ?? 0, visibleKeys.length - 1)];
  const drop = (owner: string, card: { posted_at: string; html_revision?: string | null }) => {
    version.current++;
    clearForYouDraft(owner, card.posted_at);
    if (card.html_revision) saveFormDraft(formDraftKey(owner, card.posted_at, card.html_revision), null);
    setItems((rows) => rows?.filter((i) => i.session_id !== owner || i.posted_at !== card.posted_at) ?? null);
  };
  const arrived = useEffectEvent((row: Waiting, result: Taken) => {
    if (row.kind === "message") {
      setTaken((rows) => [...rows, row]);
      refreshNow.current();
    }
    if (row.card) {
      const { posted_at: posted, line, n } = row.card;
      const receipt: Receipt = {
        stage: result.stage ?? "queued",
        digest: result.digest,
        owner: row.session_id,
        title: line,
        n,
        posted,
        time: row.at,
        text: row.text || line,
      };
      changeReceipts((rows) => [receipt, ...rows.filter((r) => r.owner !== receipt.owner || r.posted !== posted)]);
      drop(row.session_id, row.card);
    }
  });
  useEffect(() => onDelivered((row, result) => arrived(row, result)), []);

  /** The words of a message taken back go where they were written. */
  const putBack = (row: Waiting) => {
    const card =
      row.card && allItems?.find((i) => i.session_id === row.session_id && i.posted_at === row.card!.posted_at);
    if (card) return saveForYouDraft(row.session_id, card, row.text);
    saveWriteDraft([loadWriteDraft(), row.text].filter(Boolean).join("\n"));
    setComposeKey((key) => key + 1);
  };
  const openAnswer = (owner: string, postedAt: string) => {
    if (owner !== sessionId) return requestOpenSession(owner);
    const key = owner + ":" + postedAt;
    const card = [...(scroll.current?.querySelectorAll<HTMLElement>("[data-card]") ?? [])].find(
      (el) => el.dataset.card === key,
    );
    card?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  const dismiss = (id: string) => {
    const next = new Set([...dismissed, id].slice(-100));
    safeSetItem(DISMISSED_KEY, [...next].join(","));
    setDismissed(next);
  };
  const shows = (id: string) => global || id === to || id === sessionId;
  const sentRows: SentRow[] = [
    ...shownReceipts.map((r) => {
      const id = receiptId(r);
      const state = RECEIPT_STATE[r.stage];
      return {
        key: id,
        state,
        text: r.text ?? r.title,
        n: r.n,
        at: r.time,
        onCheck: state === "delivered" ? undefined : () => void check(r),
        checking: checking === id,
        onDismiss: () => changeReceipts((current) => current.filter((row) => receiptId(row) !== id)),
      };
    }),
    ...messages
      .filter((m) => shows(m.session_id) && !dismissed.has(m.id))
      .map((m) => ({
        key: m.id,
        state: m.answered
          ? ("answered" as const)
          : m.stage === "received" || m.stage === "sent"
            ? ("delivered" as const)
            : m.stage,
        text: m.text,
        n: m.n,
        at: m.sent_at,
        onOpen: m.answered ? () => openAnswer(m.session_id, m.answered!) : undefined,
        onDismiss: m.stage === "queued" ? undefined : () => dismiss(m.id),
      })),
    ...taken
      .filter((m) => shows(m.session_id) && !messages.some((known) => known.id === m.id))
      .map((m) => ({ key: m.id, state: "queued" as const, text: m.text, n: 0, at: m.at })),
    ...waiting.rows.filter((r) => shows(r.session_id)).map((r) => waitingRow(r, putBack)),
  ].sort((a, b) => b.at.localeCompare(a.at));
  // These stay in view by themselves. Terminal shows its own.
  const notSent = waiting.shown.filter((r) => r.kind !== "terminal");
  return (
    <div
      data-testid="for-you"
      onFocus={(e) => {
        if (!coarse || !isField(e.target) || !e.target.closest("[data-card]")) return;
        clearTimeout(leaving.current);
        setAnswering(true);
      }}
      // The box returns after the tap that left the card, or its return would move the page under that tap.
      onBlur={() => {
        clearTimeout(leaving.current);
        leaving.current = setTimeout(() => setAnswering(false), 300);
      }}
      // Where the keyboard covers the page instead of shrinking it, lift the boxes above it.
      style={keyboardHeight > 0 ? { paddingBottom: keyboardHeight } : undefined}
      className="flex flex-col flex-1 min-h-0 min-w-0 bg-surface-900 text-left"
    >
      <div className="relative mx-3 my-2 flex shrink-0 items-center gap-1.5">
        <div
          role="group"
          aria-label="For you lanes"
          className={`grid h-11 min-w-0 flex-1 ${showGlobal ? "grid-cols-3" : "grid-cols-2"} rounded-md bg-surface-950 p-[3px] md:h-9`}
        >
          {(["Global", "This session", "Agents"] as const).map((label, index) => {
            if (index === 0 && !showGlobal) return null;
            const selected = index === 2 ? agents : !agents && global === (index === 0);
            return (
              <button
                key={label}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setAgents(index === 2);
                  if (index < 2) setGlobal(index === 0);
                }}
                className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs font-medium ${selected ? "bg-surface-800 shadow-sm text-text-primary" : "text-text-secondary hover:bg-surface-850"}`}
              >
                <span>{label}</span>{" "}
                <span className="font-mono tabular-nums text-text-secondary">
                  {index === 2
                    ? (agentQueues?.reduce((sum, q) => sum + q.items.length, 0) ?? "")
                    : items
                      ? index === 0
                        ? items.length
                        : local.length
                      : ""}
                </span>
              </button>
            );
          })}
        </div>
        {!readOnly && <SentMarker rows={sentRows} />}
      </div>
      {global && (
        <div className="-mt-1 flex shrink-0 justify-end px-3 pb-1">
          <button
            type="button"
            aria-pressed={allOpen}
            onClick={() => {
              safeSetItem(ALL_OPEN_KEY, allOpen ? "0" : "1");
              setAllOpen(!allOpen);
            }}
            className={`cursor-pointer rounded px-2 py-0.5 text-xs ${allOpen ? "bg-surface-800 text-text-primary" : "text-text-secondary hover:bg-surface-850"}`}
          >
            All open
          </button>
        </div>
      )}
      <div
        ref={scroll}
        data-for-you-scroll
        onScroll={(e) => offsets.current.set(view, e.currentTarget.scrollTop)}
        className="min-h-0 flex-1 overflow-y-auto px-3 pb-3"
      >
        {agents && <ForAgentLane queues={agentQueues} now={told.now} sessionId={sessionId} />}
        {!agents && !!queued && (
          <p data-testid="for-you-held" className="pb-2 text-xs text-status-waiting">
            {overdue ? (
              <OverdueNotice inputMissing={inputMissing} count={queued} onInspectQueue={onInspectQueue} />
            ) : inputMissing ? (
              <MissingInputNotice count={queued} />
            ) : (
              `${queued === 1 ? "1 message waits" : queued + " messages wait"} until the terminal input is empty`
            )}
          </p>
        )}
        {!agents && failed && (
          <p role="alert" className="text-xs text-status-error">
            Could not refresh For you
          </p>
        )}
        {!agents && items && !visible.length && (
          <p className="pt-3 text-xs text-text-secondary">
            {global ? "No open items" : "No open items in this session"}
          </p>
        )}
        <ol hidden={agents} className={agents ? "" : "flex flex-col gap-2.5 [reading-flow:flex-visual]"}>
          {!global &&
            ORDER.map((state) => {
              const group = local.filter((i) => i.state === state);
              if (!group[0]) return null;
              return (
                <li
                  key={state}
                  data-testid="for-you-section"
                  data-state={state}
                  style={{ order: positions.get(identity(group[0]))! - 1 }}
                >
                  <h3
                    className={`flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider ${KIND[state].text}`}
                  >
                    {KIND[state].label}
                    <span className="rounded bg-surface-800 px-1.5 text-text-secondary">{group.length}</span>
                    <span aria-hidden className="h-px flex-1 bg-surface-800" />
                  </h3>
                </li>
              );
            })}
          {items && (
            <InitialCards snapshot={allItems} view={view} lead={(key) => positions.has(key)}>
              {[...gone, ...items].map((item) => {
                const key = identity(item);
                const isGone = !open.has(key);
                const owner = item.session_id;
                return (
                  <Item
                    key={key}
                    item={isGone ? { ...item, state: "answer" } : item}
                    gone={isGone}
                    order={positions.get(key)}
                    global={global}
                    compact={global && !allOpen && key !== expanded}
                    onOpen={() => setOpened({ key, at: visibleKeys.indexOf(key) })}
                    readOnly={readOnly}
                    savedDraft={drafts.get(key) ?? ""}
                    now={now}
                    onDraft={(text) => saveForYouDraft(owner, item, text)}
                    onAnswer={async (text, revision) => {
                      const card = {
                        posted_at: item.posted_at,
                        line: item.line,
                        n: item.n,
                        html_revision: revision,
                      };
                      // A card that is no longer open takes no answer; the words go as a message naming it.
                      const kept = enqueue({
                        id: submissionId(),
                        session_id: owner,
                        ...(isGone
                          ? { kind: "message", text: answerMessage(item.line, text) }
                          : { kind: "answer", text, card }),
                      });
                      if (!kept) return NO_ROOM;
                      if (isGone) drop(owner, item);
                      else clearForYouDraft(owner, item.posted_at);
                      return null;
                    }}
                    onClose={async (how) => {
                      const err = isGone ? null : await closeForYou(owner, item.posted_at, how);
                      if (!err) drop(owner, item);
                      return err;
                    }}
                  />
                );
              })}
            </InitialCards>
          )}
        </ol>
      </div>
      {!readOnly && !agents && !answering && (
        <div className="shrink-0 border-t border-surface-700/60 px-3 pt-2 pb-2">
          {/* The words he is writing need the room the keyboard leaves. */}
          {!keyboardOpen && notSent.length > 0 && (
            <div className="max-h-[30vh] overflow-y-auto">
              {notSent.map((r) => (
                <SentRowView key={r.id} row={waitingRow(r, putBack)} />
              ))}
            </div>
          )}
          {to && (
            <ForYouCompose
              key={composeKey}
              to={to}
              title={targets.find((s) => s.id === to)?.title ?? "this session"}
              onSend={(text) => {
                const kept = enqueue({ id: submissionId(), kind: "message", session_id: to, text });
                if (!kept) reportError(`Not sent: ${NO_ROOM}`);
                return kept;
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
