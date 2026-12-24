import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Check, CircleAlert, Clock, ImagePlus, X } from "lucide-react";
import { useIsCoarsePointer } from "../hooks/useIsCoarsePointer";
import {
  loadWriteDraft,
  saveWriteDraft,
  type ForYouMessage,
  type OutboxMessage,
  type WriteTarget,
} from "../lib/forYouMessages";
import { usePastedImages, withImagePaths } from "../lib/usePastedImages";
import { PastedImageChips } from "./PastedImageChips";
import { SpeakButton, SpeakingError, SpeakingRow } from "./Speaking";
import { useSpeech } from "../hooks/useSpeech";

/** Opens the phone's or the computer's picture picker. */
export function PictureButton({ onFiles, disabled }: { onFiles: (files: File[]) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        hidden
        data-testid="for-you-picture-input"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          onFiles(files);
        }}
      />
      <button
        type="button"
        aria-label="Add picture"
        title="Add picture"
        disabled={disabled}
        // A press must not take focus from the box, which would close the soft keyboard.
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => input.current?.click()}
        className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-md text-text-secondary hover:bg-surface-800 hover:text-text-primary disabled:opacity-40"
      >
        <ImagePlus size={19} aria-hidden />
      </button>
    </>
  );
}

const ROW = {
  queued: { label: "Sent", text: "text-text-secondary", Icon: Clock },
  sending: { label: "Sending", text: "text-text-secondary", Icon: Clock },
  sent: { label: "Delivered", text: "text-status-running", Icon: Check },
  received: { label: "Delivered", text: "text-status-running", Icon: Check },
  answered: { label: "Answered", text: "text-status-running", Icon: Check },
  unknown: { label: "Not confirmed", text: "text-status-waiting", Icon: CircleAlert },
  failed: { label: "Not sent", text: "text-status-error", Icon: CircleAlert },
};

/** What he wrote and where it is now, newest last, next to the box. */
export function SentMessages({
  messages,
  outbox,
  onOpen,
  onRetry,
  onDismiss,
}: {
  messages: ForYouMessage[];
  outbox: OutboxMessage[];
  onOpen: (postedAt: string) => void;
  onRetry: (message: OutboxMessage) => void;
  onDismiss: (id: string) => void;
}) {
  const rows = [
    ...messages.map((m) => ({ ...m, state: m.answered ? ("answered" as const) : m.stage, local: null, why: "" })),
    ...outbox.map((m) => ({ ...m, answered: null, local: m, why: m.why ?? "" })),
  ].sort((a, b) => a.sent_at.localeCompare(b.sent_at));
  return rows.map((row) => {
    const { label, text, Icon } = ROW[row.state];
    const local = row.local;
    return (
      <div key={row.id} data-testid="for-you-sent" className="flex min-h-11 items-center gap-2 text-[13px]">
        <span role="status" className={`flex shrink-0 items-center gap-1.5 ${text}`}>
          <Icon size={14} aria-hidden />
          {label}
        </span>
        <span className="min-w-0 flex-1 truncate text-text-secondary" title={[row.why, row.text].join("\n").trim()}>
          {row.text}
        </span>
        {row.answered && (
          <button
            type="button"
            onClick={() => onOpen(row.answered!)}
            className="h-11 shrink-0 cursor-pointer px-2 font-medium text-brand-400"
          >
            Open
          </button>
        )}
        {local && (local.state === "failed" || local.state === "unknown") && (
          <button
            type="button"
            onClick={() => onRetry(local)}
            className="h-11 shrink-0 cursor-pointer px-2 font-medium text-brand-400"
          >
            Try again
          </button>
        )}
        {row.state !== "sending" && row.state !== "queued" && (
          <button
            type="button"
            aria-label="Dismiss message"
            onClick={() => onDismiss(row.id)}
            className="grid h-11 w-8 shrink-0 cursor-pointer place-items-center text-text-secondary hover:text-text-primary"
          >
            <X size={14} aria-hidden />
          </button>
        )}
      </div>
    );
  });
}

/**
 * The box for anything, without a card. On a touch screen it is one row until it is touched or holds a draft.
 * Mount it with the session as `key`: its draft and its pictures belong to one session.
 */
export function ForYouCompose({
  to,
  sessions,
  onPick,
  onSend,
}: {
  to: string;
  sessions: readonly WriteTarget[];
  onPick: (id: string) => void;
  onSend: (text: string) => void;
}) {
  const coarse = useIsCoarsePointer();
  const [draft, setDraft] = useState(() => loadWriteDraft(to));
  const [focused, setFocused] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const pasted = usePastedImages(to);
  const edit = (text: string) => {
    setDraft(text);
    saveWriteDraft(to, text);
  };
  const speech = useSpeech(draft, edit);
  const open = !coarse || focused || !!speech.running || draft !== "" || pasted.images.length > 0;
  const title = sessions.find((s) => s.id === to)?.title ?? "this session";
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "";
    if (draft) el.style.height = `${Math.max(44, el.scrollHeight)}px`;
  }, [draft]);
  const ready = !pasted.uploading && (draft.trim() !== "" || pasted.ready);
  const send = () => {
    if (!ready) return;
    onSend(withImagePaths(draft, pasted.images));
    edit("");
    pasted.clear();
  };
  return (
    <form
      aria-label="Write without a card"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
      // Only the text opens the box: opening on a button's focus would move that button from under the tap.
      onFocus={(e) => {
        if ((e.target as EventTarget) instanceof HTMLTextAreaElement) setFocused(true);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
      className="rounded-lg border border-surface-700 bg-surface-950 transition-colors duration-200 ease-out focus-within:border-brand-600"
    >
      {open && (
        <label className="flex items-center gap-1.5 px-3 pt-1 text-[13px] text-text-secondary">
          To
          <select
            aria-label="To"
            value={to}
            onChange={(e) => onPick(e.target.value)}
            className="h-10 min-w-0 flex-1 cursor-pointer truncate bg-transparent font-medium text-text-primary focus:outline-none"
          >
            {sessions.map((s) => (
              <option key={s.id} value={s.id} className="bg-surface-900">
                {s.title}
              </option>
            ))}
          </select>
        </label>
      )}
      <PastedImageChips images={pasted.images} onRemove={pasted.remove} />
      {speech.running && <SpeakingRow speech={speech} draft={draft} />}
      <SpeakingError speech={speech} />
      <div hidden={!!speech.running} className={open ? "flex flex-wrap items-center" : "flex items-center"}>
        <textarea
          ref={box}
          aria-label="Write to a session"
          rows={1}
          value={draft}
          onChange={(e) => edit(e.target.value)}
          onPaste={pasted.onPaste}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || coarse) return;
            e.preventDefault();
            send();
          }}
          placeholder={`Write to ${title}`}
          style={{ fontSize: "16px" }}
          className={`block max-h-[33vh] min-h-11 resize-none bg-transparent px-3 py-2.5 leading-snug text-text-primary placeholder:text-text-dim focus:outline-none ${open ? "w-full" : "order-2 min-w-0 flex-1 pl-0"}`}
        />
        <PictureButton onFiles={pasted.add} />
        <span className={open ? "ml-auto" : "order-3"}>
          <SpeakButton speech={speech} at={() => box.current?.selectionEnd ?? draft.length} />
        </span>
        {open && (
          <button
            type="submit"
            aria-label="Send"
            disabled={!ready}
            onPointerDown={(e) => e.preventDefault()}
            className="my-1 mr-1.5 grid size-10 cursor-pointer place-items-center rounded-full bg-brand-600 text-surface-950 disabled:opacity-40"
          >
            <ArrowUp size={19} aria-hidden />
          </button>
        )}
      </div>
    </form>
  );
}
