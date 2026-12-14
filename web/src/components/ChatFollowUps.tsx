import { ArrowUp, ChevronDown, ChevronUp, Pencil, X } from "lucide-react";
import { useState } from "react";

import type { FollowUp } from "../hooks/useFollowUps";
export function ChatFollowUps({
  items,
  update,
  canSend,
  busy,
  send,
}: {
  items: FollowUp[];
  update: (items: FollowUp[]) => void;
  canSend: boolean;
  busy: boolean;
  send: (item: FollowUp) => void;
}) {
  const [edit, setEdit] = useState<string>();
  const [expanded, setExpanded] = useState(true);
  const [value, setValue] = useState("");
  const first = items[0];
  if (!first) return null;
  const move = (i: number, j: number) => {
    const next = items.slice();
    [next[i], next[j]] = [next[j]!, next[i]!];
    update(next);
  };
  const locked = busy || first.after != null;
  return (
    <fieldset disabled={busy} className="mb-1.5 min-w-0 text-xs text-text-secondary">
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="flex min-h-8 items-center gap-1 font-medium text-text-primary"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          Up next · {items.length}
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        <span className="ml-auto">{first.after != null ? "Unconfirmed" : "Unsent"}</span>
        {canSend && !locked && !edit && (
          <button
            type="button"
            className="flex min-h-8 items-center gap-1 rounded-md bg-surface-800 px-2 text-text-primary"
            onClick={() => send(first)}
          >
            <ArrowUp size={14} />
            Send next
          </button>
        )}
      </div>
      {expanded && (
        <div className="max-h-[22dvh] overflow-y-auto">
          {items.map((item, i) => (
            <div key={item.id} className="flex min-h-9 items-center gap-1 border-t border-surface-700/60">
              <span className="w-4 shrink-0 font-mono">{i + 1}</span>
              {edit === item.id ? (
                <>
                  <textarea
                    aria-label={"Prompt " + (i + 1)}
                    className="min-w-0 flex-1 bg-surface-800 p-1 text-base"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={!value.trim() || value.trimStart().startsWith("/")}
                    onClick={() => {
                      update(items.map((row) => (row === item ? { ...row, text: value.trim() } : row)));
                      setEdit(undefined);
                    }}
                  >
                    Save
                  </button>
                  <button type="button" onClick={() => setEdit(undefined)}>
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate" title={item.text}>
                    {item.text}
                  </span>
                  {!locked && !edit && (
                    <>
                      {i > 0 && (
                        <button
                          type="button"
                          className="grid size-8 place-items-center"
                          aria-label={"Move prompt " + (i + 1) + " up"}
                          onClick={() => move(i, i - 1)}
                        >
                          <ChevronUp size={16} />
                        </button>
                      )}
                      {i + 1 < items.length && (
                        <button
                          type="button"
                          className="grid size-8 place-items-center"
                          aria-label={"Move prompt " + (i + 1) + " down"}
                          onClick={() => move(i, i + 1)}
                        >
                          <ChevronDown size={16} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="grid size-8 place-items-center"
                        aria-label={"Edit prompt " + (i + 1)}
                        onClick={() => {
                          setValue(item.text);
                          setEdit(item.id);
                        }}
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        type="button"
                        className="grid size-8 place-items-center"
                        aria-label={"Remove prompt " + (i + 1)}
                        onClick={() => update(items.filter((row) => row !== item))}
                      >
                        <X size={15} />
                      </button>
                    </>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </fieldset>
  );
}
