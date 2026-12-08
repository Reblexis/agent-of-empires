import type { ReactNode } from "react";
import ReactMarkdown, { type ExtraProps } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

import { parseChart, type ForYouChart } from "../lib/forYouChart";
import { ShikiSyntaxHighlighter } from "./acp/Markdown";
import { Quote } from "./ReadingPane";

type Element = { type: "element"; tagName: string; properties?: Record<string, unknown>; children?: unknown[] };

function isElement(n: unknown, tag?: string): n is Element {
  return !!n && (n as Element).type === "element" && (!tag || (n as Element).tagName === tag);
}

function textOf(n: unknown): string {
  if (!n || typeof n !== "object") return "";
  const node = n as { type: string; value?: string; children?: unknown[] };
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(textOf).join("");
}

function findInput(n: unknown): Element | null {
  if (isElement(n, "input")) return n;
  if (!isElement(n)) return null;
  for (const c of n.children ?? []) {
    const hit = findInput(c);
    if (hit) return hit;
  }
  return null;
}

function hasClass(el: Element, name: string): boolean {
  const cls = el.properties?.className;
  return Array.isArray(cls) && cls.includes(name);
}

/** Horizontal bars from zero, one color: a single series needs no legend; each bar carries its value. */
function Chart({ chart }: { chart: ForYouChart }) {
  const max = Math.max(...chart.rows.map((r) => Math.abs(r.value)), 0) || 1;
  const negative = chart.rows.some((r) => r.value < 0);
  return (
    <figure
      data-testid="for-you-chart"
      className="my-2 rounded-md border border-surface-700 bg-surface-950 px-3 py-2.5"
    >
      {chart.title && (
        <figcaption className="mb-2 font-mono text-[11px] uppercase tracking-wider text-text-dim">
          {chart.title}
        </figcaption>
      )}
      <div className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5">
        {chart.rows.map((row) => {
          // The longest bar stops short of the edge so its value label still fits.
          const pct = (Math.abs(row.value) / max) * (negative ? 40 : 80);
          const left = negative ? (row.value < 0 ? 50 - pct : 50) : 0;
          return (
            <div key={row.label} className="contents">
              <span className="max-w-[12rem] truncate text-[12px] text-text-secondary" title={row.label}>
                {row.label}
              </span>
              <span className="relative flex h-5 items-center" title={`${row.label}: ${row.shown}`}>
                {negative && <span aria-hidden className="absolute left-1/2 top-0 h-full w-px bg-surface-600" />}
                <span
                  data-testid="for-you-bar"
                  className="absolute h-3 rounded-[3px] bg-brand-500"
                  style={{ left: `${left}%`, width: `max(${pct}%, 2px)` }}
                />
                <span
                  className="absolute whitespace-nowrap font-mono text-[11px] text-text-primary"
                  style={
                    row.value < 0 ? { right: `calc(${100 - left}% + 4px)` } : { left: `calc(${left + pct}% + 4px)` }
                  }
                >
                  {row.shown}
                </span>
              </span>
            </div>
          );
        })}
      </div>
    </figure>
  );
}

function Diff({ code }: { code: string }) {
  const lines = code.replace(/\n$/, "").split("\n");
  const added = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
  const removed = lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length;
  return (
    <div
      data-testid="for-you-diff"
      className="my-2 overflow-hidden rounded-md border border-surface-700 bg-surface-950"
    >
      <div className="flex gap-2 border-b border-surface-800 px-3 py-1 font-mono text-[11px]">
        <span className="text-status-running">+{added}</span>
        <span className="text-status-error">−{removed}</span>
      </div>
      <pre className="!m-0 overflow-x-auto !rounded-none !border-0 py-1 font-mono text-[12px] leading-[1.45]">
        {lines.map((l, i) => {
          const tone =
            l.startsWith("+") && !l.startsWith("+++")
              ? "bg-status-running/10 text-status-running"
              : l.startsWith("-") && !l.startsWith("---")
                ? "bg-status-error/10 text-status-error"
                : l.startsWith("@@")
                  ? "text-status-unread"
                  : "text-text-secondary";
          return (
            <div key={i} className={`px-3 ${tone}`}>
              {l || " "}
            </div>
          );
        })}
      </pre>
    </div>
  );
}

function Pre({ node, children }: { children?: ReactNode } & ExtraProps) {
  const code = node?.children.find((c) => isElement(c, "code"));
  if (!isElement(code)) return <pre>{children}</pre>;
  const lang = ((code.properties?.className as string[] | undefined) ?? [])
    .find((c) => c.startsWith("language-"))
    ?.slice("language-".length);
  const source = textOf(code).replace(/\n$/, "");
  if (lang === "chart") {
    const chart = parseChart(source);
    if (chart) return <Chart chart={chart} />;
  }
  if (lang === "diff") return <Diff code={source} />;
  return <ShikiSyntaxHighlighter language={lang ?? "text"} code={source} />;
}

/** A checklist shows how far along it is before its lines. */
function List({ node, children, className }: { children?: ReactNode; className?: string } & ExtraProps) {
  if (!node || !hasClass(node as Element, "contains-task-list")) return <ul className={className}>{children}</ul>;
  const boxes = node.children.filter((c) => isElement(c, "li")).map(findInput);
  const total = boxes.filter(Boolean).length;
  const done = boxes.filter((b) => b?.properties?.checked).length;
  return (
    <div className="my-2">
      <div
        data-testid="for-you-progress"
        className="mb-1.5 flex items-center gap-2"
        role="img"
        aria-label={`${done} of ${total} done`}
      >
        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-800">
          <span
            className="block h-full rounded-full bg-status-running"
            style={{ width: `${total ? (done / total) * 100 : 0}%` }}
          />
        </span>
        <span className="font-mono text-[11px] text-text-dim">
          {done}/{total}
        </span>
      </div>
      <ul className="!my-0 !pl-0 !list-none">{children}</ul>
    </div>
  );
}

const COMPONENTS = {
  blockquote: Quote,
  pre: Pre,
  ul: List,
  li: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <li className={className === "task-list-item" ? "flex items-start gap-2 [&>input]:mt-1" : className}>{children}</li>
  ),
  input: (props: React.ComponentPropsWithoutRef<"input">) => (
    <input {...props} className="accent-[var(--color-status-running)]" />
  ),
  a: ({ href, children }: { href?: string; children?: ReactNode }) => (
    <a href={href} target="_blank" rel="noopener noreferrer" className="break-words text-status-unread underline">
      {children}
    </a>
  ),
  table: ({ children }: { children?: ReactNode }) => (
    <div className="acp-table-block">
      <div className="acp-table-wrap">
        <table>{children}</table>
      </div>
    </div>
  ),
};

/** A For you item's body: the session's reply, with its charts, diffs, checklists and tables drawn. */
export function ForYouBody({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={COMPONENTS}>
      {text}
    </ReactMarkdown>
  );
}
