import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CortexMark, CortexWordmark } from "./CortexMark";

const folds = (svg: Element) => svg.querySelectorAll("[data-part='fold']").length;
const points = (svg: Element) => svg.querySelectorAll("[data-part='team']").length;

describe("CortexMark", () => {
  it("draws two folds at 24 px and one at 16 px, always with the core and four team points", () => {
    const { container } = render(<><CortexMark size={24} label="big" /><CortexMark size={16} label="small" /></>);
    const [big, small] = Array.from(container.querySelectorAll("svg"));
    expect(folds(big!)).toBe(2);
    expect(folds(small!)).toBe(1);
    for (const svg of [big!, small!]) {
      expect(points(svg)).toBe(4);
      expect(svg.querySelectorAll("[data-part='core']")).toHaveLength(1);
      expect(svg).toHaveAttribute("viewBox", "0 0 48 48");
    }
  });

  it("two marks on one page use different gradient ids", () => {
    const { container } = render(<><CortexMark /><CortexMark /></>);
    const ids = Array.from(container.querySelectorAll("linearGradient")).map((g) => g.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const svg of Array.from(container.querySelectorAll("svg"))) {
      const id = svg.querySelector("linearGradient")!.id;
      expect(svg.querySelector("[data-part='core']")).toHaveAttribute("fill", `url(#${id})`);
    }
  });

  it("the label is the accessible name, and an empty label hides the mark", () => {
    render(<><CortexMark label="Cortex Prime" size={20} /><CortexMark label="" size={14} /></>);
    expect(screen.getByRole("img", { name: "Cortex Prime" })).toHaveAttribute("width", "20");
    expect(screen.getAllByRole("img")).toHaveLength(1);
  });

  it("the wordmark is the mark plus CORTEX", () => {
    const { container } = render(<CortexWordmark />);
    expect(container.textContent).toBe("CORTEX");
    expect(container.querySelector(".cortex-wordmark svg")).not.toBeNull();
  });
});
