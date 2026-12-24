// Messages `aoe send` holds while the session's input box has an unsent
// draft. Spec: docs/guides/send-queue.md.

export function MissingInputNotice({ count }: { count: number }) {
  return `${count === 1 ? "1 message waits" : count + " messages wait"}. Terminal input not found for 2 minutes.`;
}

export function OverdueNotice({
  count,
  inputMissing,
  onInspectQueue,
}: {
  count: number;
  inputMissing?: boolean;
  onInspectQueue?: () => void;
}) {
  return (
    <span role="status" className="flex items-center gap-2 text-xs text-status-waiting">
      <span>
        {inputMissing ? (
          <MissingInputNotice count={count} />
        ) : count === 1 ? (
          "1 message queued."
        ) : (
          count + " messages queued."
        )}{" "}
        Oldest waiting 5+ minutes.
      </span>
      {onInspectQueue && (
        <button type="button" className="ml-auto min-h-8 shrink-0 text-text-primary" onClick={onInspectQueue}>
          Open Terminal
        </button>
      )}
    </span>
  );
}

export function QueuedMessagesBand({
  count,
  inputMissing,
  overdue,
  onInspectQueue,
}: {
  count: number | undefined;
  inputMissing?: boolean;
  overdue?: boolean;
  onInspectQueue?: () => void;
}) {
  if (!count) return null;
  return (
    <div
      data-testid="queued-messages-band"
      className="shrink-0 px-3 py-1 text-xs text-left text-text-secondary bg-surface-850 border-b border-surface-700"
    >
      {overdue ? (
        <OverdueNotice inputMissing={inputMissing} count={count} onInspectQueue={onInspectQueue} />
      ) : inputMissing ? (
        <MissingInputNotice count={count} />
      ) : (
        `${count === 1 ? "1 message" : count + " messages"} waiting for your input to be empty`
      )}
    </div>
  );
}
