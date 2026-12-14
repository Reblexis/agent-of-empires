import { ChevronRight } from "lucide-react";
import type { SidebarGroup } from "../lib/sidebarGroups";

export function TaskPath({
  groups,
  sessionId,
  onOpen,
}: {
  groups: SidebarGroup[];
  sessionId: string | null;
  onOpen: (id: string) => void;
}) {
  const current = groups.find((g) =>
    g.workspaces.some((v) => (v.subtree ?? v.workspace.sessions).some((s) => s.id === sessionId)),
  );
  if (current?.task?.number == null) return null;
  const byTask = new Map(groups.map((g) => [g.task?.number, g] as const));
  const path: SidebarGroup[] = [];
  for (
    let g: SidebarGroup | undefined = current;
    g && !path.includes(g);
    g = g.task?.parent == null ? undefined : byTask.get(g.task.parent)
  )
    path.unshift(g);
  const role = current.workspaces.find((v) => v.isMain && v.workspace.sessions.some((s) => s.id === sessionId))?.role;
  return (
    <nav
      aria-label="Task path"
      className="flex items-center shrink-0 gap-1 h-[38px] px-4 overflow-x-auto border-b border-surface-700/50 font-mono text-[11px] text-text-secondary"
    >
      {path.map((g, i) => {
        const main = g.workspaces.find((v) => v.isMain)?.workspace.sessions[0];
        return (
          <span key={g.id} className="inline-flex items-center gap-1 shrink-0">
            {i > 0 && <ChevronRight size={10} aria-hidden />}
            {main && main.id !== sessionId ? (
              <a
                className="py-2 hover:text-text-primary"
                title={g.task?.title ?? undefined}
                href={`/session/${encodeURIComponent(main.id)}`}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  e.preventDefault();
                  onOpen(main.id);
                }}
              >
                #{g.task?.number}
              </a>
            ) : (
              <span className={g === current ? "text-brand-400" : ""}>#{g.task?.number}</span>
            )}
          </span>
        );
      })}
      {role && <span className="ml-auto font-sans max-[660px]:hidden">{role}</span>}
    </nav>
  );
}
