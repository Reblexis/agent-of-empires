// Timeline's second section: a day of his work replayed. Contract: docs/guides/activity-log.md, "Replay".
import { useEffect, useMemo, useRef, useState } from "react";
import { getActivityReplay } from "../lib/api";
import {
  OTHER,
  clock,
  clockSeconds,
  dayBounds,
  duration,
  replyBins,
  sessionColors,
  shiftDay,
  visits,
  type LogRow,
  type ReplayDay,
  type Visit,
} from "../lib/replay";
import { wallNow } from "../lib/plannerTimeline";
import { requestOpenSession } from "../lib/sessionRoute";

const DAY_MS = 86_400_000;
const SHOWN = 4;

interface Flat {
  at: number;
  visit: number;
  row: number | null;
}

function Title({ name }: { name: string }) {
  const m = /^(#\d+)\s+(.*)$/.exec(name);
  return m ? (
    <>
      <em className="not-italic font-mono text-[10.5px] text-text-dim mr-1.5">{m[1]}</em>
      {m[2]}
    </>
  ) : (
    <>{name}</>
  );
}

function dayLabel(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

/** The daemon answers `warming` while a cold build runs; ask again after this. */
const WARMING_RETRY_MS = 2000;

export function ReplaySection({ timeZone, taskTitles }: { timeZone: string; taskTitles: Map<number, string> }) {
  const today = wallNow(new Date(), timeZone).slice(0, 10);
  const [day, setDay] = useState(today);
  const [loaded, setLoaded] = useState<{ from: number; end: number; data: ReplayDay | null } | null>(null);
  const [pos, setPos] = useState<{ from: number; i: number } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [mode, setMode] = useState<"sessions" | "tasks">("sessions");
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [openRows, setOpenRows] = useState<Set<string>>(new Set());
  const feed = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const programmatic = useRef(false);

  const bounds = useMemo(() => dayBounds(day, timeZone), [day, timeZone]);
  useEffect(() => {
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const ask = () =>
      getActivityReplay(bounds.from, bounds.to, controller.signal).then((d) => {
        if (controller.signal.aborted) return;
        if (d && "warming" in d) {
          retry = setTimeout(ask, WARMING_RETRY_MS);
          return;
        }
        setLoaded({ from: bounds.from, end: Math.min(bounds.to, Date.now()), data: d });
      });
    ask();
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [bounds]);
  const current = loaded?.from === bounds.from ? loaded : null;
  const data = current?.data ?? null;
  const failed = current !== null && data === null;
  const end = current?.end ?? bounds.to;
  const vs = useMemo(() => (data ? visits(data, end) : []), [data, end]);
  const flat = useMemo(() => {
    const out: Flat[] = [];
    vs.forEach((v, i) => {
      out.push({ at: v.start, visit: i, row: null });
      v.rows.forEach((r, j) => out.push({ at: r.at, visit: i, row: j }));
    });
    return out;
  }, [vs]);
  const colors = useMemo(() => (data ? sessionColors(data) : new Map<string, string>()), [data]);
  const color = (s: string | null) => (s ? (colors.get(s) ?? OTHER) : "transparent");
  const name = (s: string | null) => (s && data?.sessions[s]?.title) || s || "";

  const cur = pos && pos.from === bounds.from ? pos.i : Math.max(0, flat.length - 1);
  const setCur = (i: number) => setPos({ from: bounds.from, i });
  const scrolledFor = useRef<number | null>(null);
  const feedRef = (el: HTMLDivElement | null) => {
    feed.current = el;
    if (el && scrolledFor.current !== bounds.from) {
      scrolledFor.current = bounds.from;
      el.scrollTop = el.scrollHeight;
    }
  };

  const rowId = (f: Flat) => (f.row === null ? `v${f.visit}` : `v${f.visit}r${f.row}`);
  const scrollTo = (i: number) => {
    const el = feed.current?.querySelector<HTMLElement>(`[data-row="${rowId(flat[i]!)}"]`);
    if (!feed.current || !el) return;
    programmatic.current = true;
    const section = el.closest("section")!;
    const top = section.offsetTop + (flat[i]!.row === null ? 0 : el.offsetTop - 30);
    feed.current.scrollTo({ top, behavior: "smooth" });
    setTimeout(() => (programmatic.current = false), 700);
  };
  const go = (i: number) => {
    const n = Math.max(0, Math.min(flat.length - 1, i));
    setCur(n);
    scrollTo(n);
  };
  useEffect(() => {
    if (!playing || cur >= flat.length - 1) return;
    const f = flat[cur]!;
    const text = f.row === null ? "" : vs[f.visit]!.rows[f.row]!.text;
    const t = setTimeout(
      () => {
        go(cur + 1);
        if (cur + 1 >= flat.length - 1) setPlaying(false);
      },
      f.row === null ? 650 : Math.min(2200, 900 + text.length * 4),
    );
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, cur, flat]);

  const at = flat[cur]?.at ?? bounds.from;
  const pct = (t: number) => `${((t - bounds.from) / DAY_MS) * 100}%`;
  const rowAt = (t: number) => {
    let i = 0;
    while (i + 1 < flat.length && flat[i + 1]!.at <= t) i++;
    return i;
  };
  const seek = (x: number) => {
    const r = strip.current!.getBoundingClientRect();
    go(rowAt(bounds.from + Math.max(0, Math.min(1, (x - r.left) / r.width)) * DAY_MS));
  };
  const onFeedScroll = () => {
    if (programmatic.current || !feed.current) return;
    const y = feed.current.scrollTop + 1;
    const rows = Array.from(feed.current.querySelectorAll<HTMLElement>("[data-row]"));
    let best = 0;
    rows.forEach((el, i) => {
      const top = el.closest("section")!.offsetTop + (el.tagName === "HEADER" ? 0 : el.offsetTop - 30);
      if (top <= y) best = i;
    });
    setCur(best);
  };

  const groups = useMemo(() => {
    if (!data) return [];
    const clockOf = clockSeconds(data);
    const bySession = data.totals.map((t) => ({
      key: t.session,
      ids: [t.session],
      name: name(t.session),
      own: t.seconds,
      clock: clockOf.get(t.session) ?? 0,
      color: color(t.session),
    }));
    if (mode === "sessions") return bySession;
    const m = new Map<string, (typeof bySession)[number]>();
    for (const s of bySession) {
      const task = data.sessions[s.key]?.task ?? null;
      const key = task ? `#${task}` : "none";
      const g = m.get(key) ?? {
        key,
        ids: [],
        name: task ? `#${task} ${taskTitles.get(task) ?? s.name.replace(/^#\d+\s*/, "")}` : "No task",
        own: 0,
        clock: 0,
        color: task ? s.color : OTHER,
      };
      g.ids.push(s.key);
      g.own += s.own;
      g.clock += s.clock;
      m.set(key, g);
    }
    return [...m.values()].sort((a, b) => b.own - a.own);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, mode, taskTitles, colors]);
  const pickedIds = new Set(groups.find((g) => g.key === picked)?.ids ?? []);
  const dim = (s: string | null) => picked !== null && !(s && pickedIds.has(s));
  const maxClock = Math.max(1, ...groups.map((g) => g.clock));
  const totalOwn = groups.reduce((n, g) => n + g.own, 0);
  const totalClock = groups.reduce((n, g) => n + g.clock, 0);
  const bins = data ? replyBins(data) : [];
  const maxBin = Math.max(1, ...bins);
  const first = data?.first ? wallNow(new Date(data.first), timeZone).slice(0, 10) : null;

  const logRow = (r: LogRow, key: string, i: number | null, last: string, place?: string) => {
    const isCur = i !== null && i === cur;
    const future = i !== null && i > cur;
    const open = openRows.has(key);
    const who =
      place ??
      (r.kind === "out"
        ? `to ${r.other ? name(r.other) : "another session"}`
        : r.kind === "in"
          ? `from ${r.other ? name(r.other) : "a script"}`
          : r.kind === "you" && r.other
            ? `in ${name(r.other)}`
            : null);
    const t = clock(r.at, timeZone);
    return (
      <div
        key={key}
        data-row={i === null ? undefined : key}
        className={`grid grid-cols-[38px_8px_1fr] px-3 pl-2.5 py-1.5 cursor-pointer transition-[opacity,background-color] duration-400 ease-out ${isCur ? "bg-brand-500/10" : ""} ${future ? "opacity-60" : ""}`}
        onClick={() => {
          if (i !== null && i !== cur) setCur(i);
          setOpenRows((s) => {
            const n = new Set(s);
            if (n.has(key)) n.delete(key);
            else n.add(key);
            return n;
          });
        }}
      >
        <span className={`font-mono text-[10.5px] leading-[19px] ${isCur ? "text-brand-400" : "text-text-dim"}`}>
          {t === last ? "" : t}
        </span>
        <i
          className={`mt-1.5 h-[7px] w-[7px] rounded-full ${r.kind === "you" ? "bg-brand-400" : r.kind === "reply" ? "border border-surface-600" : "bg-accent-500"}`}
          aria-hidden
        />
        <div className="min-w-0 pl-2">
          {who && (
            <div
              className={`font-mono text-[10.5px] leading-[19px] truncate ${r.kind === "you" ? "text-brand-500" : "text-accent-500"}`}
            >
              {who}
            </div>
          )}
          <div
            className={`break-words leading-[19px] ${r.kind === "you" ? "text-[13px] text-text-primary" : `text-xs text-text-secondary ${open ? "" : "line-clamp-2"}`}`}
          >
            {r.text}
          </div>
        </div>
      </div>
    );
  };

  return (
    <section aria-label="Replay" data-testid="timeline-replay" className="-mx-1">
      <div className="flex items-center gap-2.5 px-3 pt-2.5 pb-2">
        <button
          type="button"
          aria-label={playing ? "Pause" : "Play"}
          className="h-[26px] w-[26px] shrink-0 rounded-full border border-surface-700 text-brand-400 grid place-items-center transition-colors duration-200 ease-out hover:border-brand-500 cursor-pointer"
          onClick={() => setPlaying((p) => !p)}
          disabled={!flat.length}
        >
          <svg viewBox="0 0 10 10" className="h-2.5 w-2.5 fill-current" aria-hidden>
            {playing ? <path d="M1.5 1h2.6v8H1.5zM5.9 1h2.6v8H5.9z" /> : <path d="M2 .8v8.4L9 5z" />}
          </svg>
        </button>
        <span className="flex-1" />
        <div className="flex items-center gap-0.5 font-mono text-[11.5px] text-text-primary">
          <button
            type="button"
            aria-label="Previous day"
            className="h-6 w-6 rounded-md text-text-dim hover:bg-surface-800 hover:text-text-primary disabled:opacity-30 cursor-pointer"
            disabled={first !== null && day <= first}
            onClick={() => {
              setDay(shiftDay(day, -1));
              setPicked(null);
            }}
          >
            ‹
          </button>
          <span>{dayLabel(day)}</span>
          <button
            type="button"
            aria-label="Next day"
            className="h-6 w-6 rounded-md text-text-dim hover:bg-surface-800 hover:text-text-primary disabled:opacity-30 cursor-pointer"
            disabled={day >= today}
            onClick={() => {
              setDay(shiftDay(day, 1));
              setPicked(null);
            }}
          >
            ›
          </button>
        </div>
      </div>
      {!data ? (
        <p role="status" className="px-3 pb-3 text-xs text-text-secondary">
          {failed ? "Replay unavailable" : "Loading..."}
        </p>
      ) : (
        <>
          <div
            ref={strip}
            data-testid="replay-strip"
            className="relative mx-3 mt-4 h-[66px] touch-none select-none cursor-ew-resize"
            onPointerDown={(e) => {
              setPlaying(false);
              e.currentTarget.setPointerCapture?.(e.pointerId);
              seek(e.clientX);
            }}
            onPointerMove={(e) => e.buttons && seek(e.clientX)}
          >
            <div className="absolute inset-x-0 top-0 h-2">
              {data.events
                .filter((e) => e.kind === "sent")
                .map((e, i) => (
                  <i key={i} className="absolute top-0 h-2 w-px bg-brand-400/85" style={{ left: pct(e.at) }} />
                ))}
            </div>
            <div className="absolute inset-x-0 top-[11px] h-[22px] overflow-hidden rounded bg-surface-850 ring-1 ring-inset ring-surface-800">
              {data.front.map((s, i) => (
                <i
                  key={`f${i}`}
                  className="absolute top-0 h-full min-w-px transition-opacity duration-300 ease-out"
                  style={{
                    left: pct(s.start),
                    width: pct(bounds.from + s.end - s.start),
                    background: color(s.session),
                    opacity: dim(s.session) ? 0.05 : 0.26,
                  }}
                />
              ))}
              {data.touched.map((s, i) => (
                <i
                  key={`t${i}`}
                  className="absolute top-0 h-full min-w-px transition-opacity duration-300 ease-out"
                  style={{
                    left: pct(s.start),
                    width: pct(bounds.from + s.end - s.start),
                    background: color(s.session),
                    opacity: dim(s.session) ? 0.12 : 1,
                  }}
                />
              ))}
            </div>
            <div className="absolute inset-x-0 top-9 h-3" aria-hidden>
              {bins.map((n, k) =>
                n ? (
                  <i
                    key={k}
                    className="absolute top-0 rounded-b-sm bg-surface-500"
                    style={{
                      left: `${k / 1.44}%`,
                      width: `calc(${1 / 1.44}% - 1px)`,
                      height: Math.max(1, Math.round(12 * Math.sqrt(n / maxBin))),
                    }}
                  />
                ) : null,
              )}
            </div>
            <div className="absolute inset-x-0 top-[52px] h-3 font-mono text-[9.5px] text-text-dim" aria-hidden>
              {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => (
                <span key={h} className="absolute leading-3" style={{ left: `${(h / 24) * 100}%` }}>
                  {String(h).padStart(2, "0")}
                </span>
              ))}
            </div>
            <div
              className="pointer-events-none absolute -top-4 bottom-4 w-0 transition-[left] duration-500 ease-out"
              style={{ left: pct(at) }}
            >
              <span className="absolute left-[-0.75px] top-4 bottom-0 w-[1.5px] bg-brand-400" />
              <b
                data-testid="replay-clock"
                className="absolute top-0 -translate-x-1/2 rounded-sm bg-brand-400 px-1.5 font-mono text-[10px] font-medium leading-[14px] text-text-on-brand whitespace-nowrap"
              >
                {clock(at, timeZone)}
              </b>
            </div>
          </div>
          <div className="pt-1.5 pb-1">
            <div className="flex items-end px-3 pb-1">
              <div className="flex flex-1 gap-3">
                {(["sessions", "tasks"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`border-b py-0.5 text-[11px] font-medium capitalize transition-colors duration-200 ease-out cursor-pointer ${mode === m ? "border-surface-600 text-text-primary" : "border-transparent text-text-dim"}`}
                    onClick={() => {
                      setMode(m);
                      setPicked(null);
                      setAll(false);
                    }}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <div className="w-[62px] text-right font-mono">
                <small className="block text-[9.5px] leading-tight text-text-dim">own</small>
                <b className="text-[12.5px] font-medium text-text-primary">{duration(totalOwn)}</b>
              </div>
              <div className="w-[62px] text-right font-mono">
                <small className="block text-[9.5px] leading-tight text-text-dim">clock</small>
                <b className="text-[12.5px] font-medium text-text-secondary">{duration(totalClock)}</b>
              </div>
            </div>
            {(all ? groups : groups.slice(0, SHOWN)).map((g) => (
              <button
                key={g.key}
                type="button"
                className={`relative grid h-7 w-full grid-cols-[8px_1fr_62px_62px] items-center px-3 text-left transition-[opacity,background-color] duration-300 ease-out hover:bg-surface-850 cursor-pointer ${picked === g.key ? "bg-surface-800" : picked ? "opacity-45" : ""}`}
                onClick={() => {
                  setPicked(picked === g.key ? null : g.key);
                  if (picked !== g.key) {
                    const i = flat.findIndex((f) => f.row === null && g.ids.includes(vs[f.visit]!.session ?? ""));
                    if (i >= 0) go(i);
                  }
                }}
              >
                <i className="h-2 w-2 rounded-sm" style={{ background: g.color }} />
                <span className="truncate pl-2 text-xs text-text-primary">
                  <Title name={g.name} />
                </span>
                <span className="text-right font-mono text-[11.5px]">{duration(g.own)}</span>
                <span className="text-right font-mono text-[11.5px] text-text-dim">{duration(g.clock)}</span>
                <span className="pointer-events-none absolute left-7 right-3 bottom-px h-0.5">
                  <s
                    className="absolute left-0 top-0 h-0.5 rounded-sm opacity-30"
                    style={{ width: `${(g.clock / maxClock) * 100}%`, background: g.color }}
                  />
                  <u
                    className="absolute left-0 top-0 h-0.5 rounded-sm"
                    style={{ width: `${(g.own / maxClock) * 100}%`, background: g.color }}
                  />
                </span>
              </button>
            ))}
            {groups.length > SHOWN && (
              <button
                type="button"
                className="block px-3 pl-7 pt-1 pb-0.5 font-mono text-[11px] text-text-dim hover:text-text-primary cursor-pointer"
                onClick={() => setAll((a) => !a)}
              >
                {all ? "Fewer" : `${groups.length - SHOWN} more`}
              </button>
            )}
          </div>
          <div
            ref={feedRef}
            data-testid="replay-feed"
            onScroll={onFeedScroll}
            onWheel={() => setPlaying(false)}
            onTouchStart={() => setPlaying(false)}
            className="relative mt-1.5 max-h-[70vh] min-h-[300px] overflow-y-auto overflow-x-hidden overscroll-contain border-t border-surface-800"
          >
            {vs.map((v, vi) => {
              const head = flat.findIndex((f) => f.visit === vi && f.row === null);
              let last = clock(v.start, timeZone);
              return (
                <section
                  key={vi}
                  className={`relative transition-opacity duration-300 ease-out ${dim(v.session) ? "opacity-25" : ""}`}
                  style={{
                    borderLeft: `2px ${v.gap ? "dashed" : "solid"} ${v.gap ? "var(--color-surface-700)" : color(v.session)}`,
                  }}
                >
                  <header
                    data-row={`v${vi}`}
                    className="sticky top-0 z-[2] grid h-[30px] cursor-pointer grid-cols-[38px_8px_1fr_auto] items-center border-b border-surface-800 bg-surface-900 pl-2.5 pr-3"
                    onClick={() => go(head)}
                  >
                    <span className={`font-mono text-[10.5px] ${head === cur ? "text-brand-400" : "text-text-dim"}`}>
                      {clock(v.start, timeZone)}
                    </span>
                    <i
                      className="h-2 w-2 rounded-sm"
                      style={
                        v.gap
                          ? { boxShadow: "inset 0 0 0 1px var(--color-surface-600)" }
                          : { background: color(v.session) }
                      }
                    />
                    {v.gap ? (
                      <span className="truncate pl-2 font-mono text-[11px] text-text-dim">
                        {v.gap} to {clock(Math.min(v.end, bounds.to - 60_000), timeZone)}
                      </span>
                    ) : (
                      <span
                        className="truncate pl-2 text-xs font-medium text-text-primary hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (v.session) requestOpenSession(v.session);
                        }}
                      >
                        <Title name={name(v.session)} />
                      </span>
                    )}
                    <span className="pl-2 font-mono text-[11px] text-text-secondary">
                      {duration(Math.round((v.gap ? v.end - v.start : v.own) / 1000))}
                    </span>
                  </header>
                  {v.rows.map((r, ri) => {
                    const i = head + 1 + ri;
                    const row = logRow(r, `v${vi}r${ri}`, i, last);
                    last = clock(r.at, timeZone);
                    return row;
                  })}
                  {v.elsewhere.length > 0 && (
                    <Elsewhere
                      visit={v}
                      render={(r, k) =>
                        logRow(
                          r,
                          k,
                          null,
                          "",
                          r.kind === "reply"
                            ? name(r.session)
                            : `${r.other ? name(r.other) : "a script"} to ${name(r.session)}`,
                        )
                      }
                    />
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

function Elsewhere({
  visit,
  render,
}: {
  visit: Visit;
  render: (r: Visit["elsewhere"][number], key: string) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const sessions = new Set(visit.elsewhere.map((r) => r.session)).size;
  const replies = visit.elsewhere.filter((r) => r.kind === "reply").length;
  const sends = visit.elsewhere.length - replies;
  const label = [
    replies ? `${replies} ${replies === 1 ? "reply" : "replies"}` : "",
    sends ? `${sends} agent ${sends === 1 ? "message" : "messages"}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <>
      <button
        type="button"
        className="block w-full pl-14 pr-3 pt-1 pb-2 text-left font-mono text-[10.5px] text-text-dim hover:text-text-secondary cursor-pointer"
        onClick={() => setOpen((o) => !o)}
      >
        {label} in {sessions} other {sessions === 1 ? "session" : "sessions"}
      </button>
      {open && (
        <div>
          {visit.elsewhere.map((r, i) => (
            <div key={i}>{render(r, `e${visit.start}-${i}`)}</div>
          ))}
        </div>
      )}
    </>
  );
}
