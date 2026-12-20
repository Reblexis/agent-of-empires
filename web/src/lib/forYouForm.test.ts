// @vitest-environment jsdom
import { expect, it } from "vitest";
import { formFields, formDraftKey, saveFormDraft, readFormDraft } from "./forYouForm";

it("rejects ambiguous, oversized or non-scalar form data without truncating it", () => {
  for (const invalid of [
    null,
    [],
    [["", true]],
    [
      ["a", false],
      ["a", ""],
    ],
    [["a", 1]],
    [["a", {}]],
    [["x".repeat(81), ""]],
    [["a", "é".repeat(1025)]],
    Array.from({ length: 129 }, (_, i) => [String(i), false]),
    Array.from({ length: 4 }, (_, i) => [String(i), "x".repeat(2048)]),
  ]) {
    expect(() => formFields(invalid)).toThrow();
  }
  expect(
    formFields([
      ["A.M1 point", "12.50"],
      ["B", false],
      ["notes", ""],
    ]),
  ).toEqual({ "A.M1 point": "12.50", B: false, notes: "" });
});

it("a local form draft belongs to only its owner, card and attachment revision", () => {
  const key = formDraftKey("owner", "time", "v1");
  saveFormDraft(key, [
    ["B", false],
    ["changes", "A\nB"],
  ]);
  expect(readFormDraft(key)).toEqual({ B: false, changes: "A\nB" });
  for (const other of [
    formDraftKey("other", "time", "v1"),
    formDraftKey("owner", "later", "v1"),
    formDraftKey("owner", "time", "v2"),
  ])
    expect(readFormDraft(other)).toBeNull();
  saveFormDraft(key, [["B", {}]]);
  expect(readFormDraft(key)).toBeNull();
  saveFormDraft(key, [["B", true]]);
  saveFormDraft(key, null);
  expect(readFormDraft(key)).toBeNull();
});
