import { useEffect, useRef, useState } from "react";
import { Mic, Square, X } from "lucide-react";
import { LEVELS, type Speech } from "../hooks/useSpeech";

export function SpeakButton({ speech, at, disabled }: { speech: Speech; at: () => number; disabled?: boolean }) {
  if (!speech.available || speech.running) return null;
  return (
    <button
      type="button"
      aria-label="Speak"
      title="Speak"
      disabled={disabled}
      onClick={() => speech.start(at())}
      className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-md text-text-secondary hover:bg-surface-800 hover:text-text-primary disabled:opacity-40"
    >
      <Mic size={19} aria-hidden />
    </button>
  );
}

/** Takes the box's place while he speaks: the draft with the words in it, then Cancel, the sound and Stop. */
export function SpeakingRow({ speech, draft }: { speech: Speech; draft: string }) {
  const [now, setNow] = useState(() => Date.now());
  const end = useRef<HTMLSpanElement>(null);
  const running = speech.running;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    // In braces: newer browsers return a promise here, which React would take for a cleanup.
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [running?.heard]);
  if (!running) return null;
  const seconds = Math.max(0, Math.floor((now - running.since) / 1000));
  const { done, pending } = running.heard;
  return (
    <div data-testid="speaking" className="w-full min-w-0">
      <p className="max-h-[33vh] min-h-11 overflow-y-auto whitespace-pre-wrap break-words px-3 py-2.5 text-[16px] leading-snug text-text-primary">
        {draft && draft + (/\s$/.test(draft) ? "" : " ")}
        <span aria-live="polite">{done}</span>
        <span className="text-text-dim">{done && pending ? " " + pending : pending}</span>
        {!done && !pending && <span className="text-text-dim">{running.stopping ? "" : "Listening"}</span>}
        <span ref={end} />
      </p>
      <div className="flex h-12 items-center gap-2 px-1.5">
        <button
          type="button"
          aria-label="Cancel speaking"
          onClick={speech.cancel}
          className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-md text-text-secondary hover:text-text-primary"
        >
          <X size={18} aria-hidden />
        </button>
        <span aria-hidden className="flex h-6 min-w-0 flex-1 items-center gap-[3px] overflow-hidden">
          {Array.from({ length: LEVELS }, (_, i) => {
            const level = running.levels[running.levels.length - LEVELS + i] ?? 0;
            return (
              <span
                key={i}
                style={{ height: `${Math.min(24, 3 + level * 160)}px` }}
                className="w-[3px] shrink-0 rounded-full bg-brand-600 transition-[height] duration-100 ease-out"
              />
            );
          })}
        </span>
        <time className="font-mono text-xs tabular-nums text-text-secondary">
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
        </time>
        <button
          type="button"
          disabled={running.stopping}
          onClick={speech.stop}
          className="flex h-10 shrink-0 cursor-pointer items-center gap-2 rounded-md bg-text-primary px-3 text-sm font-medium text-surface-950 disabled:opacity-60"
        >
          <Square size={11} aria-hidden className="fill-status-error text-status-error" />
          {running.stopping ? "Finishing" : "Stop"}
        </button>
      </div>
    </div>
  );
}

export function SpeakingError({ speech }: { speech: Speech }) {
  if (!speech.error) return null;
  return (
    <p role="alert" className="px-3 pb-1 text-xs text-status-error">
      {speech.error}
    </p>
  );
}
