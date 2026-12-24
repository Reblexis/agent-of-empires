import { test, expect } from "./helpers/mockedTest";
import { devices } from "@playwright/test";
import { mockTerminalApis } from "./helpers/terminal-mocks";

const { defaultBrowserType: _browser, ...pixel } = devices["Pixel 7"];
test.use({
  ...pixel,
  viewport: { width: 412, height: 800 },
  permissions: ["microphone"],
});

test("For you on a phone: speak, correct, and only then send", async ({ page }) => {
  // A pretend microphone: a real sound stream through the real recorder.
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const out = audio.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      return out.stream;
    };
  });
  await mockTerminalApis(page, { tool: "claude", sessionFields: { title: "Assistant" } });
  await page.route("**/api/for-you", (r) => r.fulfill({ json: { items: [], messages: [] } }));
  await page.route("**/api/dictation", (r) => r.fulfill({ json: { available: true } }));
  const sent: string[] = [];
  await page.route("**/for-you/message", (r) => {
    sent.push(r.request().postDataJSON().message);
    return r.fulfill({ json: { n: 1, stage: "queued" } });
  });
  let sound = 0;
  await page.routeWebSocket(/\/api\/dictation\/ws/, (ws) => {
    ws.onMessage((message) => {
      if (message === "end") {
        ws.send(JSON.stringify({ text: "can you check the relese", final: true }));
        ws.send(JSON.stringify({ end: true }));
      } else if (!sound++) ws.send(JSON.stringify({ text: "can you", final: false }));
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Speak" }).tap();
  const speaking = page.getByTestId("speaking");
  await expect(speaking).toContainText("can you");
  await speaking.getByRole("button", { name: "Stop" }).tap();
  const box = page.getByLabel("Write to a session");
  await expect(box).toHaveValue("can you check the relese");
  expect(sound).toBeGreaterThan(0);
  expect(sent).toEqual([]);
  await box.fill("can you check the release");
  await page.getByRole("button", { name: "Send", exact: true }).tap();
  await expect.poll(() => sent).toEqual(["can you check the release"]);
});
