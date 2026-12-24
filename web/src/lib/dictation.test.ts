// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hear, heardText, insertSpoken, startRecording, type Heard } from "./dictation";

vi.mock("./token", () => ({ getToken: () => null }));
vi.mock("./deviceBinding", () => ({ getOrCreateDeviceBindingSecret: () => "device" }));

it("settles a turn's words when they are final and keeps earlier turns", () => {
  const said = [
    { text: "můžeš se", final: false },
    { text: "můžeš se podívat", final: true },
    { text: "on the release", final: false },
    { end: true },
  ];
  const heard = said.reduce<Heard>(hear, { done: "", pending: "" });
  expect(heard).toEqual({ done: "můžeš se podívat", pending: "on the release" });
  expect(heardText(heard)).toBe("můžeš se podívat on the release");
});

it("puts the words where the cursor was", () => {
  const cases: [string, number, string, string][] = [
    ["", 0, " ahoj ", "ahoj"],
    ["please check", 6, "quickly", "please quickly check"],
    ["please ", 7, "check", "please check"],
    ["line\n", 5, "next", "line\nnext"],
    ["kept", 4, " ", "kept"],
  ];
  for (const [draft, at, spoken, result] of cases) expect(insertSpoken(draft, at, spoken)).toBe(result);
});

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket;
  readyState = 0;
  sent: unknown[] = [];
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: () => void;
  constructor() {
    FakeSocket.last = this;
  }
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  say(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}
let track: { stop: ReturnType<typeof vi.fn> };
let port: { onmessage?: (e: { data: { pcm: ArrayBuffer; level: number } }) => void };

beforeEach(() => {
  track = { stop: vi.fn() };
  port = {};
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "running";
      audioWorklet = { addModule: async () => {} };
      createMediaStreamSource = () => ({ connect: () => {} });
      close = async () => {};
    },
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      port = port;
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const start = async () => {
  const on = { words: vi.fn(), level: vi.fn(), end: vi.fn() };
  const recording = startRecording(on);
  await vi.waitFor(() => expect(port.onmessage).toBeTruthy());
  return { on, recording, ws: FakeSocket.last };
};

it("keeps sound from before the connection, and ends once the last words came", async () => {
  const { on, recording, ws } = await start();
  const pcm = new ArrayBuffer(4);
  port.onmessage!({ data: { pcm, level: 0.1 } });
  recording.stop();
  expect(track.stop).toHaveBeenCalled();
  ws.open();
  expect(ws.sent).toEqual([pcm, "end"]);
  ws.say({ text: "hello", final: true });
  expect(on.end).not.toHaveBeenCalled();
  ws.say({ end: true });
  expect(on.words).toHaveBeenLastCalledWith({ done: "hello", pending: "" });
  expect(on.end.mock.calls).toEqual([[undefined]]);
});

it("says so when it breaks off or the last words never come, and stays silent after Cancel", async () => {
  const broken = await start();
  broken.ws.close();
  expect(broken.on.end).toHaveBeenCalledWith(expect.stringContaining("broke off"));
  expect(track.stop).toHaveBeenCalled();

  const late = await start();
  vi.useFakeTimers();
  late.ws.open();
  late.recording.stop();
  vi.advanceTimersByTime(6000);
  expect(late.on.end).toHaveBeenCalledWith(expect.stringContaining("last words"));
  vi.useRealTimers();

  const cancelled = await start();
  cancelled.recording.cancel();
  expect(cancelled.on.end).not.toHaveBeenCalled();
});
