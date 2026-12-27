import { useEffect, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { chooseChatModel, listChatModels, type ChatMenuFailure, type ChatModelRow } from "../lib/api";

/** The levels each agent's menu offers for most models; one a model lacks is refused by the menu. */
const LEVELS: Record<string, string[]> = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  codex: ["Low", "Medium", "High", "Extra high", "Persistent"],
};

const WHY: Record<ChatMenuFailure, string> = {
  refused: "Not possible now. Finish the draft or prompt in Terminal, or choose there.",
  unconfirmed: "Not confirmed. Check the model in Terminal.",
  menu_open: "The model menu may still be open in Terminal. Close it there with Escape before you send.",
};

/** `claude-opus-5-6` as the menu writes it: `Opus 5.6`; `gpt-6.2-sol` as `GPT-6.2-Sol`. */
export function modelName(id: string): string {
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(id);
  if (claude)
    return claude[1]![0]!.toUpperCase() + claude[1]!.slice(1) + " " + [claude[2], claude[3]].filter(Boolean).join(".");
  if (!id.startsWith("gpt-")) return id;
  return "GPT" + id.slice(3).replace(/-([a-z])/g, (_, c: string) => "-" + c.toUpperCase());
}

const levelName = (tool: string, effort: string) =>
  LEVELS[tool]?.find((l) => l.toLowerCase() === effort.toLowerCase()) ?? (effort === "xhigh" ? "Extra high" : effort);

export interface Chosen {
  model: string;
  effort: string | null;
}

/** The model label and, once pressed, the choice for this session (docs/guides/web/terminal.md, "Chat"). */
export function ChatModel({
  sessionId,
  tool,
  label,
  current,
  underway,
  open,
  setOpen,
  onChosen,
  onShowTerminal,
}: {
  sessionId: string;
  tool: string;
  label: string;
  current: Chosen | null;
  /** The conversation has begun, so another model reads it again from the start. */
  underway: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  onChosen: (chosen: Chosen) => void;
  onShowTerminal: () => void;
}) {
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Model and effort for this session"
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => setOpen(!open)}
        className="-ml-1.5 inline-flex h-8 max-w-full min-w-0 items-center gap-1 rounded px-1.5 text-[13px] whitespace-nowrap text-text-secondary transition-colors duration-150 ease-out hover:bg-surface-800 hover:text-text-primary aria-expanded:bg-surface-700 aria-expanded:text-text-primary"
      >
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDown
          size={14}
          aria-hidden
          className={`shrink-0 transition-transform duration-200 ease-out ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <Choice
          sessionId={sessionId}
          tool={tool}
          current={current}
          underway={underway}
          onChosen={onChosen}
          onShowTerminal={onShowTerminal}
        />
      )}
    </>
  );
}

function Choice({
  sessionId,
  tool,
  current,
  underway,
  onChosen,
  onShowTerminal,
}: {
  sessionId: string;
  tool: string;
  current: Chosen | null;
  underway: boolean;
  onChosen: (chosen: Chosen) => void;
  onShowTerminal: () => void;
}) {
  const [models, setModels] = useState<ChatModelRow[] | null>(null);
  const [shown, setShown] = useState<Chosen | null>(current);
  const [failure, setFailure] = useState<ChatMenuFailure | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void listChatModels(sessionId).then((menu) => {
      if (!active) return;
      if ("failure" in menu) return setFailure(menu.failure);
      setModels(menu.models);
      const now = menu.models.find((m) => m.current);
      if (now) setShown((was) => ({ model: now.name, effort: menu.effort ?? was?.effort ?? null }));
    });
    return () => {
      active = false;
    };
  }, [sessionId]);
  const choose = async (model: string, effort: string | null) => {
    setBusy(true);
    setFailure(null);
    const result = await chooseChatModel(sessionId, model, effort);
    setBusy(false);
    if ("failure" in result) return setFailure(result.failure);
    setShown(result);
    onChosen(result);
  };
  const level = shown?.effort ? levelName(tool, shown.effort) : null;
  return (
    <div
      role="dialog"
      aria-label="Model and effort for this session"
      className={`absolute bottom-full left-0 z-40 mb-2 max-h-[calc(100dvh-275px)] max-w-full overflow-y-auto rounded-lg border border-surface-700 bg-surface-850 py-3 shadow-xl max-[660px]:w-full ${tool === "codex" ? "w-[480px]" : "w-[368px]"}`}
    >
      <div className="px-3.5 pb-1.5 text-[13px] text-text-dim">Model for this session</div>
      {underway && models && (
        <p className="px-3.5 pb-2 text-[13px] text-text-secondary">
          After a change of model the next answer takes longer and uses more tokens.
        </p>
      )}
      {!models && !failure && (
        <p role="status" className="px-3.5 py-1 text-sm text-text-secondary">
          Reading the agent's menu…
        </p>
      )}
      {models && (
        <div role="radiogroup" aria-label="Model">
          {models.map((m) => (
            <button
              type="button"
              role="radio"
              aria-checked={m.name === shown?.model}
              disabled={busy}
              key={m.name}
              onClick={() => void choose(m.name, tool === "claude" ? (shown?.effort ?? null) : null)}
              className="group flex min-h-8 w-full items-center gap-2.5 px-3.5 py-1 text-left text-sm transition-colors duration-150 ease-out hover:bg-surface-800 disabled:opacity-60 max-[660px]:min-h-11 max-[660px]:text-base"
            >
              <span
                className={`shrink-0 group-aria-checked:font-semibold group-aria-checked:text-brand-400 max-[660px]:flex-1 ${tool === "codex" ? "min-w-[104px]" : "min-w-[78px]"}`}
              >
                {m.name}
              </span>
              <span className="min-w-0 flex-1 truncate text-[13px] text-text-dim max-[660px]:hidden">{m.about}</span>
              <Check
                size={16}
                aria-hidden
                className="shrink-0 text-brand-400 opacity-0 transition-opacity duration-200 ease-out group-aria-checked:opacity-100"
              />
            </button>
          ))}
        </div>
      )}
      {models && shown && (
        <div className="mt-2.5 border-t border-surface-700 pt-3">
          <div className="px-3.5 pb-1.5 text-[13px] text-text-dim">Effort</div>
          <div role="radiogroup" aria-label="Effort" className="flex px-1.5">
            {LEVELS[tool]?.map((l) => (
              <button
                type="button"
                role="radio"
                aria-checked={l === level}
                disabled={busy}
                key={l}
                onClick={() => void choose(shown.model, l)}
                className="h-8 flex-auto border-b border-surface-700 px-1.5 text-[13px] whitespace-nowrap text-text-secondary transition-colors duration-200 ease-out hover:text-text-primary aria-checked:border-b-2 aria-checked:border-brand-400 aria-checked:font-semibold aria-checked:text-brand-400 disabled:opacity-60 max-[660px]:h-11 max-[660px]:text-[15px]"
              >
                {l}
              </button>
            ))}
          </div>
        </div>
      )}
      {failure && (
        <div role="alert" className="px-3.5 pt-2.5 text-sm text-text-primary">
          {WHY[failure]}
          <button type="button" className="block min-h-8 text-brand-400" onClick={onShowTerminal}>
            Open Terminal
          </button>
        </div>
      )}
    </div>
  );
}
