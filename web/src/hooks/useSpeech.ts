import { useCallback, useEffect, useRef, useState } from "react";
import {
  dictationAvailable,
  heardText,
  insertSpoken,
  startRecording,
  type Heard,
  type Recording,
} from "../lib/dictation";

/** How many sound levels are kept to draw. */
export const LEVELS = 18;
const NOTHING: Heard = { done: "", pending: "" };

export interface Speech {
  available: boolean;
  /** Set while a recording runs. */
  running: { heard: Heard; levels: number[]; since: number; stopping: boolean } | null;
  error: string | null;
  start: (at: number) => void;
  stop: () => void;
  cancel: () => void;
}

/**
 * Speaking into one box. The words go into the draft when it ends, however it ends; only Cancel drops them.
 * It never sends.
 */
export function useSpeech(draft: string, onDraft: (text: string) => void): Speech {
  const [available, setAvailable] = useState(false);
  const [running, setRunning] = useState<Speech["running"]>(null);
  const [error, setError] = useState<string | null>(null);
  const recording = useRef<Recording | null>(null);
  const heard = useRef(NOTHING);
  const cursor = useRef(0);
  const latest = useRef({ draft, onDraft });
  useEffect(() => {
    latest.current = { draft, onDraft };
  });
  const keep = useCallback(() => {
    const words = heardText(heard.current);
    heard.current = NOTHING;
    recording.current = null;
    if (words) latest.current.onDraft(insertSpoken(latest.current.draft, cursor.current, words));
  }, []);
  useEffect(() => {
    let mounted = true;
    void dictationAvailable().then((yes) => mounted && setAvailable(yes));
    return () => {
      mounted = false;
      if (!recording.current) return;
      recording.current.cancel();
      keep();
    };
  }, [keep]);
  const drop = () => {
    recording.current?.cancel();
    recording.current = null;
    heard.current = NOTHING;
    setRunning(null);
  };
  return {
    available,
    running,
    error,
    start: (at) => {
      if (recording.current) return;
      cursor.current = at;
      heard.current = NOTHING;
      setError(null);
      setRunning({ heard: NOTHING, levels: [], since: Date.now(), stopping: false });
      recording.current = startRecording({
        words: (words) => {
          heard.current = words;
          setRunning((r) => r && { ...r, heard: words });
        },
        level: (level) => setRunning((r) => r && { ...r, levels: [...r.levels, level].slice(-LEVELS) }),
        end: (why) => {
          setError(why ?? null);
          setRunning(null);
          keep();
        },
      });
    },
    stop: () => {
      recording.current?.stop();
      setRunning((r) => r && { ...r, stopping: true });
    },
    cancel: drop,
  };
}
