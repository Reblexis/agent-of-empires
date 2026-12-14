import { useLayoutEffect, useRef } from "react";

/** Measure rendered gutters so font loading, details and wrapped titles move the forks with the rows. */
export function TaskBranches() {
  const svg = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const layer = svg.current!;
    const list = layer.parentElement!;
    const nodes = Array.from(list.querySelectorAll<HTMLElement>("[data-tree-node]"));
    const draw = () => {
      const origin = list.getBoundingClientRect();
      const centers = new Map<Element, { x: number; y: number }>();
      const quiet: string[] = [],
        active: string[] = [];
      for (const node of nodes) {
        const marker = node.querySelector("[data-tree-marker]");
        if (!marker) continue;
        const box = marker.getBoundingClientRect();
        const x = box.left + box.width / 2 - origin.left,
          y = box.top + box.height / 2 - origin.top;
        centers.set(node, { x, y });
        const parent = node.parentElement?.closest("[data-tree-node]");
        const from = parent && centers.get(parent);
        if (!from) continue;
        const r = Math.min(10, Math.max(0, x - from.x));
        const d = `M${from.x} ${from.y} V${y - r} Q${from.x} ${y} ${from.x + r} ${y} H${x}`;
        (node.dataset.onPath ? active : quiet).push(d);
      }
      layer.children[0]!.setAttribute("d", quiet.join(" "));
      for (const path of Array.from(layer.children).slice(1)) path.setAttribute("d", active.join(" "));
    };
    draw();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(draw);
    observer.observe(list);
    for (const node of nodes) observer.observe(node);
    return () => observer.disconnect();
  });
  return (
    <svg
      ref={svg}
      aria-hidden="true"
      className="absolute inset-0 w-full h-full pointer-events-none"
      fill="none"
      strokeLinecap="round"
    >
      <path className="stroke-text-secondary/25" />
      <path className="stroke-brand-400/10" strokeWidth="5" />
      <path data-selected-fork="" className="stroke-brand-400" strokeWidth="1.6" />
    </svg>
  );
}
