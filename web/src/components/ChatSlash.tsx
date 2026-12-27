import { useEffect, useMemo, useRef, useState } from "react";
import { fetchSkills } from "../lib/api";

/** Chat's "/" list (docs/guides/web/terminal.md, "Chat"). */
export interface SlashItem {
  /** As written into the message, e.g. `/design` or, for a Codex skill, `$design`. */
  text: string;
  about: string;
  command: boolean;
}

const COMMANDS: Record<string, SlashItem[]> = Object.fromEntries(
  [
    ["claude", "clear"],
    ["codex", "new"],
  ].map(([tool, fresh]) => [
    tool,
    [
      { text: "/compact", about: "Shorten the conversation to free context", command: true },
      { text: "/" + fresh, about: "Start a new conversation", command: true },
      { text: "/model", about: "Model and effort for this session", command: true },
    ],
  ]),
);

/** The installed skills this agent reads, loaded once `wanted`. */
export function useAgentSkills(tool: string | undefined, wanted: boolean): SlashItem[] {
  const [skills, setSkills] = useState<SlashItem[]>([]);
  const load = wanted && (tool === "claude" || tool === "codex");
  useEffect(() => {
    if (!load || !tool) return;
    let active = true;
    void fetchSkills().then((data) => {
      if (!active || !data?.roots || !data.skills) return;
      const roots = new Set(data.roots.filter((r) => r.consumers.includes(tool)).map((r) => r.id));
      const found = new Map<string, SlashItem>();
      for (const s of data.skills) {
        const name = tool === "claude" ? s.directory : s.name;
        if (s.provenance.kind !== "external" || !roots.has(s.provenance.root) || !/^[\w.-]+$/.test(name)) continue;
        found.set(name, { text: (tool === "claude" ? "/" : "$") + name, about: s.description, command: false });
      }
      setSkills([...found.values()].sort((a, b) => a.text.localeCompare(b.text)));
    });
    return () => {
      active = false;
    };
  }, [load, tool]);
  return skills;
}

/** What the "/" being typed at the end of `draft` can become; null when none is. */
export function slashItems(tool: string | undefined, draft: string, skills: SlashItem[]): SlashItem[] | null {
  const query = /(?:^|\s)\/([^\s/]*)$/.exec(draft)?.[1]?.toLowerCase();
  const commands = tool ? COMMANDS[tool] : undefined;
  if (query === undefined || !commands) return null;
  const name = (item: SlashItem) => item.text.slice(1).toLowerCase();
  // A command counts only as the whole message.
  const first = /^\s*\/\S*$/.test(draft) ? commands.filter((c) => name(c).startsWith(query)) : [];
  const rest = skills.filter((s) => name(s).includes(query));
  return [
    ...first,
    ...rest.filter((s) => name(s).startsWith(query)),
    ...rest.filter((s) => !name(s).startsWith(query)),
  ];
}

/** Whether Chat may send a message that starts with "/": a command that needs no menu, or an installed skill. */
export function sendableSlash(tool: string | undefined, text: string, skills: SlashItem[]): boolean {
  const written = text.trim();
  if (written !== "/model" && tool && COMMANDS[tool]?.some((c) => c.text === written)) return true;
  const word = /^\/\S+/.exec(written)?.[0];
  return skills.some((s) => s.text === word);
}

export function SlashList({
  items,
  marked,
  take,
}: {
  items: SlashItem[];
  marked: number;
  take: (item: SlashItem) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const groups = useMemo(
    () =>
      [
        { title: "Commands", rows: items.map((item, i) => ({ item, i })).filter((r) => r.item.command) },
        { title: "Skills", rows: items.map((item, i) => ({ item, i })).filter((r) => !r.item.command) },
      ].filter((g) => g.rows.length > 0),
    [items],
  );
  useEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView?.({ block: "nearest" });
  }, [marked, items]);
  return (
    <div
      ref={list}
      role="listbox"
      aria-label="Skills and commands"
      className="absolute right-0 bottom-full left-0 z-30 mb-2 max-h-[min(384px,46vh)] overflow-y-auto overscroll-contain rounded-lg border border-surface-700 bg-surface-850 py-1 shadow-xl"
    >
      {groups.length === 0 && (
        <p className="px-3.5 py-2.5 text-sm text-text-secondary">No skill or command with this name</p>
      )}
      {groups.map(({ title, rows }) => (
        <div key={title} role="group" aria-label={title}>
          <div className="px-3.5 pt-2.5 pb-1 text-[13px] text-text-dim">{title}</div>
          {rows.map(({ item, i }) => (
            <button
              type="button"
              role="option"
              aria-selected={i === marked}
              key={item.text}
              // A press must not take focus from the box, which would close the soft keyboard.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => take(item)}
              className="flex min-h-8 w-full items-center gap-2.5 px-3.5 py-1 text-left transition-colors duration-150 ease-out hover:bg-surface-800 aria-selected:bg-surface-800 max-[660px]:min-h-11 max-[660px]:flex-col max-[660px]:items-stretch max-[660px]:gap-0 max-[660px]:py-1.5"
            >
              <span className="min-w-[132px] shrink-0 font-mono text-[13px] max-[660px]:text-[15px]">{item.text}</span>
              <span className="min-w-0 flex-1 truncate text-[13px] text-text-dim">{item.about}</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
