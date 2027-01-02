import { useEffect, useRef, useState } from "react";
import { Check, CircleAlert, Clock, X } from "lucide-react";
import { useOutsideDismiss } from "./useOutsideDismiss";

/** One thing he sent from For you, an answer to a card or a message from the box. */
export interface SentRow {
  key: string;
  state: "waiting" | "queued" | "delivered" | "answered" | "unknown" | "failed";
  text: string;
  n: number;
  at: string;
  why?: string;
  onOpen?: () => void;
  onRetry?: () => void;
  retryLabel?: string;
  /** Takes a waiting message back to where it was written. */
  onChange?: () => void;
  onCheck?: () => void;
  checking?: boolean;
  onDismiss?: () => void;
}

const STATE = {
  waiting: { label: "Waiting", text: "text-status-waiting", Icon: Clock },
  queued: { label: "Sent", text: "text-text-secondary", Icon: Clock },
  delivered: { label: "Delivered", text: "text-status-running", Icon: Check },
  answered: { label: "Answered", text: "text-status-running", Icon: Check },
  unknown: { label: "Not confirmed", text: "text-status-waiting", Icon: CircleAlert },
  failed: { label: "Not sent", text: "text-status-error", Icon: CircleAlert },
};

const time = (at: string) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

function Action({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="h-11 shrink-0 cursor-pointer px-2 text-[13px] font-medium text-brand-400 disabled:opacity-50"
    >
      {label}
    </button>
  );
}

export function SentRowView({ row }: { row: SentRow }) {
  const { label, text, Icon } = STATE[row.state];
  return (
    <div data-testid="for-you-sent" className="flex min-h-11 items-center gap-1 text-[13px]">
      <div className="min-w-0 flex-1 py-1.5">
        <div className="flex items-center gap-1.5">
          <span role="status" className={`flex shrink-0 items-center gap-1.5 ${text}`}>
            <Icon size={14} aria-hidden />
            {label}
          </span>
          {row.why && <span className="truncate text-text-dim">{row.why}</span>}
          <span className="ml-auto shrink-0 font-mono text-[11px] text-text-dim">
            {row.n > 0 && `#${row.n} · `}
            <time dateTime={row.at}>{time(row.at)}</time>
          </span>
        </div>
        <div className="truncate text-text-secondary" title={row.text}>
          {row.text}
        </div>
      </div>
      {row.onOpen && <Action label="Open" onClick={row.onOpen} />}
      {row.onRetry && <Action label={row.retryLabel ?? "Try again"} onClick={row.onRetry} />}
      {row.onChange && <Action label="Change" onClick={row.onChange} />}
      {row.onCheck && (
        <Action label={row.checking ? "Checking…" : "Check"} onClick={row.onCheck} disabled={row.checking} />
      )}
      {row.onDismiss && (
        <button
          type="button"
          aria-label={row.state === "waiting" ? "Take back message" : "Dismiss message"}
          onClick={row.onDismiss}
          className="grid h-11 w-8 shrink-0 cursor-pointer place-items-center text-text-secondary hover:text-text-primary"
        >
          <X size={14} aria-hidden />
        </button>
      )}
    </div>
  );
}

/** Stands for everything he sent, at the top right of For you. Spec: docs/guides/session-for-you.md, "The sent marker". */
export function SentMarker({ rows }: { rows: SentRow[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useOutsideDismiss(open, [root], () => setOpen(false));
  // A press inside a card's document never reaches this page; it only takes the focus.
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("blur", close);
    return () => window.removeEventListener("blur", close);
  }, [open]);
  if (!rows.length) return null;
  const waiting = rows.filter((r) => r.state === "waiting" || r.state === "queued").length;
  const unsure = rows.filter((r) => r.state === "unknown").length;
  const said = [unsure && `${unsure} not confirmed`, (waiting || !unsure) && `${waiting || "none"} on its way`];
  const Icon = unsure ? CircleAlert : waiting ? Clock : Check;
  return (
    <div ref={root} className="shrink-0">
      <button
        type="button"
        aria-label={`Sent messages: ${said.filter(Boolean).join(", ")}`}
        title="Sent messages"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={`flex h-11 min-w-11 cursor-pointer items-center justify-center gap-1 rounded-md px-2 text-xs md:h-9 md:min-w-9 hover:bg-surface-800 ${open ? "bg-surface-800" : ""} ${unsure ? "text-status-waiting" : "text-text-secondary"}`}
      >
        <Icon size={15} aria-hidden />
        {unsure + waiting > 0 && <span className="font-mono tabular-nums">{unsure + waiting}</span>}
      </button>
      {open && (
        <div
          role="group"
          aria-label="Sent messages"
          className="absolute top-full right-0 z-10 mt-1 max-h-[50vh] w-full max-w-[380px] divide-y divide-surface-700/60 overflow-y-auto rounded-lg border border-surface-700 bg-surface-850 px-3 shadow-lg transition-opacity duration-200 ease-out starting:opacity-0"
        >
          {rows.map((row) => (
            <SentRowView key={row.key} row={row} />
          ))}
        </div>
      )}
    </div>
  );
}
