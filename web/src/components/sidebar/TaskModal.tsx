import { useRef, useState } from "react";
import { CancelButton, ConfirmButton, Dialog } from "../Dialog";
import { useDialogFocus } from "../dialogHooks";
import { parseTaskInput } from "../../lib/sessionTask";

const DIALOG_ID = "session-task-modal";
const PROMPT_ID = `${DIALOG_ID}-prompt`;

/** Assign a session to a planner task by number (docs/guides/session-tasks.md). */
export function TaskModal({
  sessionTitle,
  currentTask,
  onSave,
  onClose,
}: {
  sessionTitle: string;
  currentTask: number | null;
  /** Resolves false on failure so the modal stays open with an error. */
  onSave: (task: number | null) => Promise<boolean>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(currentTask == null ? "" : String(currentTask));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useDialogFocus(inputRef, true);

  const handleSave = async () => {
    const next = parseTaskInput(value);
    if (next === "invalid") return setError("Enter a task number.");
    setSaving(true);
    setError(null);
    if (await onSave(next)) return onClose();
    setSaving(false);
    setError("Failed to set the task.");
    inputRef.current?.focus();
  };

  return (
    <Dialog
      id={DIALOG_ID}
      title="Set task"
      describedBy={PROMPT_ID}
      bodyClassName="px-5 py-4 space-y-3"
      onDismiss={() => !saving && onClose()}
      footer={
        <>
          <CancelButton onClick={onClose} disabled={saving} />
          <ConfirmButton
            onClick={handleSave}
            busy={saving}
            testId="session-task-modal-save"
            className="text-white bg-brand-600/90 hover:bg-brand-600"
          >
            {saving ? "Saving..." : "Save"}
          </ConfirmButton>
        </>
      }
    >
      <p id={PROMPT_ID} className="text-[13px] text-text-secondary">
        The task <span className="text-text-primary">{sessionTitle}</span> works on.
      </p>
      <input
        ref={inputRef}
        type="text"
        inputMode="numeric"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (!saving) void handleSave();
          }
          if (e.key === "Escape" && !saving) onClose();
        }}
        placeholder="Task number (blank for none)"
        data-testid="session-task-modal-input"
        className="w-full bg-surface-900 border border-surface-700 rounded px-2 py-1.5 text-[13px] font-mono text-text-primary focus:outline-none focus:border-brand-600"
      />
      {error && (
        <p data-testid="session-task-modal-error" className="text-[12px] text-status-error">
          {error}
        </p>
      )}
    </Dialog>
  );
}
