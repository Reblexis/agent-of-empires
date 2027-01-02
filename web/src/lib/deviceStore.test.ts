import { beforeEach, expect, it } from "vitest";
import { forgetKept, keep, kept, MAX_KEPT_CHARS } from "./deviceStore";

beforeEach(forgetKept);

it("keeps the newest within the limit and drops the oldest first", async () => {
  const third = Math.ceil(MAX_KEPT_CHARS / 3) + 1;
  for (const key of ["a", "b", "c"]) {
    await keep(key, { key }, third);
    await new Promise((r) => setTimeout(r, 2));
  }
  expect(await kept("a")).toBeNull();
  expect(await kept("b")).toEqual({ key: "b" });
  expect(await kept("c")).toEqual({ key: "c" });
});

it("a write under way at sign-out brings nothing back", async () => {
  const late = keep("terminal", "text", 4);
  await forgetKept();
  await late;
  expect(await kept("terminal")).toBeNull();
});
