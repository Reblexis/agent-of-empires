/** The phone's Read | Terminal switch (docs/guides/web/terminal.md): names the view shown and switches to the other. */
export function PhoneViewSwitch({
  reading,
  onRead,
  onTerminal,
  className = "",
}: {
  reading: boolean;
  onRead: () => void;
  onTerminal: () => void;
  className?: string;
}) {
  const tab = (on: boolean) =>
    `px-3 py-1.5 text-sm transition-colors ${on ? "bg-surface-700 font-semibold text-text-primary" : "text-text-secondary"}`;
  return (
    <div
      role="group"
      aria-label="View"
      className={`inline-flex overflow-hidden rounded-md border border-surface-700 bg-surface-900/95 ${className}`}
    >
      <button
        type="button"
        aria-pressed={reading}
        data-testid="terminal-show-reading"
        className={tab(reading)}
        onClick={onRead}
      >
        Read
      </button>
      <button
        type="button"
        aria-pressed={!reading}
        data-testid="reading-show-terminal"
        className={tab(!reading)}
        onClick={onTerminal}
      >
        Terminal
      </button>
    </div>
  );
}
