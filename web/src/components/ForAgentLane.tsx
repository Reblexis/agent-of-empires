import type { ForAgentQueue } from "../lib/api";
import { ago } from "../lib/forYouChart";
import { requestOpenSession } from "../lib/sessionRoute";
import { ForYouBody } from "./ForYouBody";

const KIND = {
  answer: { label: "Ask", text: "text-status-error", bg: "bg-status-error", border: "border-l-status-error" },
  info: { label: "Report", text: "text-status-running", bg: "bg-status-running", border: "border-l-status-running" },
};

function SessionLink({ id, title, className }: { id: string | null; title: string; className: string }) {
  if (!id)
    return (
      <span title={title} className={className}>
        {title}
      </span>
    );
  return (
    <a
      href={`/session/${encodeURIComponent(id)}`}
      title={title}
      onClick={(e) => {
        if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          requestOpenSession(id);
        }
      }}
      className={`${className} hover:underline`}
    >
      {title}
    </a>
  );
}

/** The Agents lane: what sessions tell each other, read-only. Spec: docs/guides/session-for-agent.md. */
export function ForAgentLane({
  queues,
  now,
  sessionId,
}: {
  queues: ForAgentQueue[] | null;
  now: number;
  sessionId: string | null;
}) {
  if (!queues) return null;
  if (!queues.length) return <p className="pt-3 text-xs text-text-secondary">Nothing between agents in the last day</p>;
  // The selected session's queue comes first; the rest keep the server's order.
  const ordered = [
    ...queues.filter((q) => q.session_id === sessionId),
    ...queues.filter((q) => q.session_id !== sessionId),
  ];
  return (
    <div className="flex flex-col gap-2.5">
      {ordered.map((queue) => (
        <section key={queue.session_id} data-testid="for-agent-queue" className="flex flex-col gap-2.5">
          <h3 className="mt-1.5 flex min-w-0 items-center gap-2 font-mono text-[11px] tracking-wider text-text-secondary">
            <SessionLink id={queue.session_id} title={queue.session_title} className="truncate text-text-primary" />
            <span className="shrink-0 rounded bg-surface-800 px-1.5">{queue.items.length}</span>
            <span aria-hidden className="h-px min-w-2 flex-1 bg-surface-800" />
            {queue.organized_at && (
              <span className="shrink-0 tracking-normal text-text-dim">organized {ago(queue.organized_at, now)}</span>
            )}
          </h3>
          {queue.items.map((item) => {
            const kind = KIND[item.state === "answer" ? "answer" : "info"];
            const level = item.rank ?? item.score;
            return (
              <article
                key={item.n}
                data-testid="for-agent-item"
                data-state={item.state}
                className={`flex flex-col gap-1.5 rounded-lg border border-l-[3px] border-y-surface-700/60 border-r-surface-700/60 bg-surface-850/60 px-3.5 py-3 ${kind.border}`}
              >
                <div className="flex min-h-6 items-center gap-1.5 whitespace-nowrap">
                  <span className={`shrink-0 font-mono text-[10px] uppercase tracking-wider ${kind.text}`}>
                    {kind.label}
                  </span>
                  <SessionLink
                    id={item.from_id}
                    title={item.from_title}
                    className="min-w-0 truncate font-mono text-xs text-text-secondary"
                  />
                  <span className="shrink-0 font-mono text-[11px] text-text-dim">#{item.n}</span>
                  {item.new && (
                    <span className="shrink-0 rounded border border-status-waiting/45 px-1 font-mono text-[10px] uppercase tracking-wider text-status-waiting">
                      new
                    </span>
                  )}
                  <span className="ml-auto flex shrink-0 items-center gap-1">
                    <span aria-hidden className="hidden gap-0.5 min-[361px]:flex">
                      {Array.from({ length: 10 }, (_, i) => (
                        <span
                          key={i}
                          className={`h-2.5 w-0.5 rounded-[1px] ${i < level ? kind.bg : "bg-surface-700"}`}
                        />
                      ))}
                    </span>
                    {item.rank !== null && item.rank !== item.score && (
                      <span
                        className="font-mono text-[11px] text-text-dim line-through"
                        role="img"
                        aria-label={`Sender's score ${item.score}`}
                      >
                        {item.score}
                      </span>
                    )}
                    <span
                      className={`font-mono text-xs ${kind.text}`}
                      role="img"
                      aria-label={`Priority ${level} of 10`}
                    >
                      {level}
                    </span>
                  </span>
                  <time dateTime={item.posted_at} className="shrink-0 font-mono text-[11px] text-text-dim">
                    {ago(item.posted_at, now)}
                  </time>
                </div>
                <div className="break-words text-[14px] font-semibold leading-snug text-text-primary">{item.line}</div>
                {item.body && (
                  <div className="break-words text-[13px] leading-normal text-text-secondary">
                    <ForYouBody text={item.body} />
                  </div>
                )}
                {item.reason && (
                  <div data-testid="for-agent-reason" className="flex gap-1.5 font-mono text-[11px] text-text-dim">
                    <span aria-hidden className="text-text-secondary">
                      ↕
                    </span>
                    {item.reason}
                  </div>
                )}
              </article>
            );
          })}
          {queue.handled.length > 0 && (
            <details data-testid="for-agent-handled" className="rounded-lg border border-surface-700/60 px-3.5 py-2">
              <summary className="cursor-pointer font-mono text-[11px] tracking-wider text-text-secondary">
                Handled {queue.handled.length}
              </summary>
              <ul className="mt-1.5 flex flex-col gap-1.5">
                {queue.handled.map((item) => (
                  <li key={item.n} className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap font-mono text-[11px] text-text-dim">
                      <span className="shrink-0 text-text-secondary">
                        {item.how === "folded" && item.into !== null ? `folded into #${item.into}` : item.how}
                      </span>
                      <SessionLink id={item.from_id} title={item.from_title} className="min-w-0 truncate" />
                      <span className="shrink-0">#{item.n}</span>
                      <time dateTime={item.closed_at} className="ml-auto shrink-0">
                        {ago(item.closed_at, now)}
                      </time>
                    </div>
                    <div className="break-words text-[13px] leading-snug text-text-secondary">{item.line}</div>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      ))}
    </div>
  );
}
