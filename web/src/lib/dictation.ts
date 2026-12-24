// One spoken message: the microphone's sound goes to aoe, the words come back.
// Spec: docs/guides/session-for-you.md, "Speaking".
import { getOrCreateDeviceBindingSecret } from "./deviceBinding";
import { getToken } from "./token";

const RATE = 24000;
/** How long after Stop the last words may take. */
const LAST_WORDS_MS = 6000;

export type Heard = { done: string; pending: string };

/** The words so far after one more message: `final` settles what was still pending. */
export function hear(heard: Heard, message: { text?: string; final?: boolean }): Heard {
  if (typeof message.text !== "string") return heard;
  if (!message.final) return { ...heard, pending: message.text };
  return { done: [heard.done, message.text].filter(Boolean).join(" "), pending: "" };
}

export const heardText = ({ done, pending }: Heard) => [done, pending].filter(Boolean).join(" ");

/** `spoken` put where the cursor was, with a space on a side that touches a word. */
export function insertSpoken(draft: string, at: number, spoken: string): string {
  const words = spoken.trim();
  if (!words) return draft;
  const before = draft.slice(0, at);
  const after = draft.slice(at);
  return before + (before && !/\s$/.test(before) ? " " : "") + words + (after && !/^\s/.test(after) ? " " : "") + after;
}

let known: Promise<boolean> | undefined;
/** Whether this server can take speech and this page may use a microphone. Asked once per page load. */
export function dictationAvailable(): Promise<boolean> {
  known ??= !navigator.mediaDevices?.getUserMedia
    ? Promise.resolve(false)
    : fetch("/api/dictation")
        .then(async (r) => r.ok && ((await r.json()) as { available?: boolean }).available === true)
        .catch(() => {
          known = undefined;
          return false;
        });
  return known;
}

function socket(): WebSocket {
  const protocols = ["aoe-auth"];
  const token = getToken();
  if (token) protocols.push(token);
  try {
    protocols.push(`aoe-device.${getOrCreateDeviceBindingSecret()}`);
  } catch {
    // Storage or crypto unavailable; let the server reject.
  }
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return new WebSocket(`${proto}//${location.host}/api/dictation/ws`, protocols);
}

export interface Recording {
  /** End it and wait for the last words; `onEnd` follows. */
  stop: () => void;
  /** End it now; nothing follows. */
  cancel: () => void;
}

/** Starts at once; every way it ends except `cancel` calls `onEnd` once, with a reason when it broke off. */
export function startRecording(on: {
  words: (heard: Heard) => void;
  level: (level: number) => void;
  end: (error?: string) => void;
}): Recording {
  let heard: Heard = { done: "", pending: "" };
  let over = false;
  let stopping = false;
  let stream: MediaStream | undefined;
  let audio: AudioContext | undefined;
  let lastWords: ReturnType<typeof setTimeout> | undefined;
  const waiting: ArrayBuffer[] = [];
  const ws = socket();

  const silence = () => {
    stream?.getTracks().forEach((track) => track.stop());
    if (audio && audio.state !== "closed") void audio.close();
  };
  const finish = (error?: string, tell = true) => {
    if (over) return;
    over = true;
    clearTimeout(lastWords);
    silence();
    ws.close();
    if (tell) on.end(error);
  };
  const end = () => {
    if (ws.readyState === WebSocket.OPEN) ws.send("end");
  };

  ws.onopen = () => {
    for (const pcm of waiting.splice(0)) ws.send(pcm);
    if (stopping) end();
  };
  ws.onmessage = (e) => {
    const message = JSON.parse(e.data as string) as { text?: string; final?: boolean; end?: boolean };
    if (message.end) return finish();
    heard = hear(heard, message);
    if (!over) on.words(heard);
  };
  ws.onclose = () => finish("The connection for speaking broke off");

  void (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (over || stopping) return silence();
      audio = new AudioContext({ sampleRate: RATE });
      await audio.audioWorklet.addModule("/assets/dictation-worklet.js");
      if (over || stopping) return silence();
      const worklet = new AudioWorkletNode(audio, "dictation", { numberOfOutputs: 0, channelCount: 1 });
      worklet.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
        if (over || stopping) return;
        on.level(e.data.level);
        if (ws.readyState === WebSocket.OPEN) ws.send(e.data.pcm);
        else waiting.push(e.data.pcm);
      };
      audio.createMediaStreamSource(stream).connect(worklet);
    } catch (e) {
      const denied = e instanceof DOMException && e.name === "NotAllowedError";
      finish(denied ? "The microphone is not allowed on this page" : "The microphone could not start");
    }
  })();

  return {
    stop: () => {
      if (over || stopping) return;
      stopping = true;
      silence();
      end();
      lastWords = setTimeout(() => finish("The last words did not arrive"), LAST_WORDS_MS);
    },
    cancel: () => finish(undefined, false),
  };
}
