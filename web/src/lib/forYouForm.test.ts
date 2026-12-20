import { expect, it } from "vitest";
import { formFields } from "./forYouForm";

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
