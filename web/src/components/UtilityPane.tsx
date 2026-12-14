import { useEffect, useMemo, useState } from "react";
import { getTaskUtility, refreshTaskUtility } from "../lib/api";
import { sessionTask } from "../lib/sessionTask";
import {
  currentEstimate,
  finishSteps,
  termMarket,
  utilityTotal,
  type TaskUtility,
  type UtilityEstimate,
  type UtilitySnapshot,
} from "../lib/taskUtility";
import type { SessionResponse } from "../lib/types";

const fixed = (v: number) => v.toFixed(2);

function when(iso: string, now: Date): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "";
  if (t.getTime() <= now.getTime()) return "now";
  const sameDay = t.toDateString() === now.toDateString();
  const time = t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return sameDay ? time : `${t.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
}

function ago(iso: string, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

function Chart({ utility, estimate }: { utility: TaskUtility; estimate: UtilityEstimate }) {
  const steps = finishSteps(utility, estimate);
  const stop = utilityTotal(utility, estimate.stop);
  if (!steps || stop == null) return null;
  const W = 320;
  const H = 96;
  const values = [stop, ...steps.map((s) => s.value)];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = Math.max((hi - lo) * 0.25, 0.25);
  const y = (v: number) => 8 + (H - 28) * (1 - (v - lo + pad) / (hi - lo + 2 * pad));
  const x = (i: number) => 8 + ((W - 16) * (i + 1)) / (steps.length + 1);
  let d = `M8,${y(stop).toFixed(1)}`;
  steps.forEach((s, i) => {
    d += ` H${x(i).toFixed(1)} V${y(s.value).toFixed(1)}`;
  });
  d += ` H${W - 8}`;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full h-24 mt-3"
      role="img"
      aria-label="Utility if you stop now and if you finish"
    >
      <line
        x1="8"
        x2={W - 8}
        y1={y(stop)}
        y2={y(stop)}
        stroke="currentColor"
        className="text-text-dim"
        strokeDasharray="4 4"
      />
      <path d={d} fill="none" strokeWidth="2" className="stroke-status-running" />
      {steps.map((s, i) => (
        <text key={s.date + i} x={x(i)} y={H - 4} textAnchor="middle" className="fill-text-dim" fontSize="10">
          {s.date}
        </text>
      ))}
    </svg>
  );
}

export function UtilityPane({
  session,
  sessions,
  readOnly,
  viewedTask,
  link,
}: {
  viewedTask?: number;
  link?: (id: number) => React.ReactNode;
  session: SessionResponse | null;
  sessions: SessionResponse[];
  readOnly: boolean;
}) {
  const resolved = useMemo(
    () => (session ? sessionTask(session, new Map(sessions.map((s) => [s.id, s]))) : null),
    [session, sessions],
  );
  const task = viewedTask ?? resolved;
  const [snap, setSnap] = useState<UtilitySnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  const [now, setNow] = useState(() => new Date());

  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (task == null) return;
    const controller = new AbortController();
    const load = async () => {
      const value = await getTaskUtility(task, controller.signal);
      if (controller.signal.aborted) return;
      if (value) setSnap(value);
      setFailed(!value);
      setNow(new Date());
    };
    void load();
    const poll = setInterval(() => void load(), 60_000);
    return () => {
      controller.abort();
      clearInterval(poll);
    };
  }, [task, version]);

  const refresh = async () => {
    if (task == null) return;
    setAsking(true);
    await refreshTaskUtility(task);
    setAsking(false);
    setVersion((v) => v + 1);
  };

  const frame = (body: React.ReactNode) => (
    <div data-testid="utility-pane" className="text-left py-3">
      <h2 className="font-semibold text-sm mb-1">Utility</h2>
      {body}
    </div>
  );
  if (task == null) return frame(<p className="text-xs text-text-secondary">This session has no task.</p>);
  if (!snap)
    return frame(<p className="text-xs text-text-secondary">{failed ? "Utility unavailable." : "Loading…"}</p>);
  const u = snap.utility;
  if (!u) return frame(<p className="text-xs text-text-secondary">{link?.(task) ?? "#" + task} has no utility.</p>);

  const estimate = currentEstimate(snap);
  const stop = estimate ? utilityTotal(u, estimate.stop) : null;
  const finish = estimate ? utilityTotal(u, estimate.finish) : null;
  const missingWeight = u.terms.some((t) => t.weight == null);
  const waiting = snap.asked && (!snap.estimate || snap.asked.at > snap.estimate.at) ? snap.asked : null;

  return frame(
    <>
      <div className="text-[11px] text-text-dim font-mono">
        {snap.source && snap.source !== task ? "Inherited from " : "Set on "}
        {link?.(snap.source ?? task) ?? "#" + task}
        {u.pricedBy ? ` · proposal #${u.pricedBy.number}` : ""}
      </div>
      <div className="mt-2 rounded-lg border border-surface-700 bg-surface-950/40 px-3 py-2 font-mono text-xs">
        <div className="text-brand-400">U = (</div>
        <ol>
          {u.terms.map((t, i) => (
            <li key={termMarket(t) + i} className="pl-3 py-1">
              <div className="break-words">
                <span className="text-text-dim">{i ? "+ " : ""}</span>
                <span className="text-brand-400">{t.weight == null ? "w" : t.weight}</span>
                <span className="text-text-dim"> × </span>
                {t.inverse && <span className="text-text-dim">(1000 − </span>}
                <span className="text-text-primary">{termMarket(t)}</span>
                {t.inverse && <span className="text-text-dim">)</span>}
              </div>
              {estimate && (
                <div className="break-words text-[11px] text-text-secondary">
                  {estimate.stop[i]!} → <span className="text-status-running">{estimate.finish[i]!}</span>
                </div>
              )}
            </li>
          ))}
        </ol>
        <div className="text-brand-400">) / {u.divisor}</div>
      </div>

      {estimate && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-surface-800 px-3 py-2">
            <div className="text-[11px] text-text-dim">Stop now</div>
            <div className="break-all text-2xl font-semibold tabular-nums">{stop == null ? "w" : fixed(stop)}</div>
          </div>
          <div className="rounded-lg bg-surface-800 px-3 py-2">
            <div className="text-[11px] text-text-dim">Finish</div>
            <div className="break-all text-2xl font-semibold tabular-nums text-status-running">
              {finish == null ? "w" : fixed(finish)}
              {stop != null && finish != null && (
                <span className="ml-2 inline-block whitespace-nowrap text-xs font-medium">
                  {finish >= stop ? "+" : "−"}
                  {fixed(Math.abs(finish - stop))}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
      {estimate && !missingWeight && <Chart utility={u} estimate={estimate} />}
      {estimate && (
        <dl className="mt-3 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          <dt className="text-text-dim">Uncertainty</dt>
          <dd className="whitespace-pre-wrap [overflow-wrap:anywhere] text-text-primary">
            {estimate.uncertainty?.trim() || "Unknown"}
          </dd>
          <dt className="text-text-dim">Shared effects</dt>
          <dd className="whitespace-pre-wrap [overflow-wrap:anywhere] text-text-primary">
            {estimate.shared_effects?.trim() || "Unknown"}
          </dd>
        </dl>
      )}
      {!estimate && (
        <p className="mt-2 text-xs text-text-secondary">{waiting ? "Awaiting forecast" : "No forecast yet"}</p>
      )}
      {missingWeight && <p className="mt-2 text-xs text-status-warning">Set every weight at the block review.</p>}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-secondary">
        {snap.estimate && (
          <span>
            Refreshed {ago(snap.estimate.at, now)}
            {snap.estimate.session &&
              " · " + (sessions.find((s) => s.id === snap.estimate?.session)?.title ?? snap.estimate.session)}
          </span>
        )}
        {waiting && <span>Asked {ago(waiting.at, now)}</span>}
        {snap.next_at && <span>Next {when(snap.next_at, now)}</span>}
        {!readOnly && snap.can_refresh && (
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={asking}
            className="ml-auto min-h-11 rounded-md bg-surface-800 px-3 text-xs text-text-primary hover:bg-surface-700 disabled:opacity-50 cursor-pointer"
          >
            {asking ? "Asking…" : "Refresh"}
          </button>
        )}
      </div>
    </>,
  );
}
