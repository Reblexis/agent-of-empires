// Messages `aoe send` holds while the session's input box has an unsent
// draft. Spec: docs/guides/send-queue.md.

export function QueuedMessagesBand({ count }: { count: number | undefined }) {
  if (!count) return null;
  return (
    <div
      data-testid="queued-messages-band"
      className="shrink-0 px-3 py-1 text-xs text-left text-text-secondary bg-surface-850 border-b border-surface-700"
    >
      {count === 1 ? "1 message" : `${count} messages`} waiting for your input to be empty
    </div>
  );
}
