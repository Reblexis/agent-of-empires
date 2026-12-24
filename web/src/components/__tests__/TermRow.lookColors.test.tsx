// @vitest-environment jsdom
// A look's stylesheet re-values agent colours through --tfg / --tbg, so each span must repeat exactly the colours
// the agent chose and nothing for the default text and ground.

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { Row } from "../live-terminal/TermRow";
import type { AnsiStyle } from "../../lib/ansi";

const span = (style: AnsiStyle) =>
  render(<Row segs={[{ text: "x", style }]} cursorCol={null} />).container.querySelector("span");

describe("Row colour markers for a look", () => {
  it("marks chosen colours, follows inverse, and leaves defaults unmarked", () => {
    const cases: [string, AnsiStyle, string | null, string | null][] = [
      ["chosen text", { fg: "rgb(1, 2, 3)" }, "rgb(1, 2, 3)", null],
      ["chosen ground", { bg: "rgb(4, 5, 6)" }, null, "rgb(4, 5, 6)"],
      // Inverse swaps the roles: the chosen text colour is now the ground.
      ["inverse of chosen text", { fg: "rgb(1, 2, 3)", inverse: true }, null, "rgb(1, 2, 3)"],
      // Inverse of the defaults stays ink on paper swapped; a look must not re-value it.
      ["inverse of defaults", { inverse: true }, null, null],
    ];
    for (const [name, style, fg, bg] of cases) {
      const el = span(style)!;
      expect(el.style.getPropertyValue("--tfg") || null, name).toBe(fg);
      expect(el.style.getPropertyValue("--tbg") || null, name).toBe(bg);
    }
    const plain = span({})!;
    expect(plain.style.getPropertyValue("--tfg") + plain.style.getPropertyValue("--tbg")).toBe("");
  });

  it("dims through a variable a look can turn off", () => {
    expect(span({ dim: true })!.getAttribute("style")).toContain("--look-term-dim-opacity, 0.6");
  });
});
