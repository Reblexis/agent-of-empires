/**
 * The phone's Read | Terminal | For you switch (docs/guides/web/terminal.md,
 * docs/guides/session-for-you.md): names the view shown and switches to another.
 */
export function PhoneViewSwitch({
  reading,
  forYou = false,
  forYouCount = 0,
  onRead,
  onTerminal,
  onForYou,
  className = "",
}: {
  reading: boolean;
  forYou?: boolean;
  forYouCount?: number;
  /** Left out when the session has no readable transcript: no Read then. */
  onRead?: () => void;
  onTerminal: () => void;
  onForYou?: () => void;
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
      {onRead && (
        <button
          type="button"
          aria-pressed={reading && !forYou}
          data-testid="terminal-show-reading"
          className={tab(reading && !forYou)}
          onClick={onRead}
        >
          Read
        </button>
      )}
      <button
        type="button"
        aria-pressed={!reading && !forYou}
        data-testid="reading-show-terminal"
        className={tab(!reading && !forYou)}
        onClick={onTerminal}
      >
        Terminal
      </button>
      {onForYou && (
        <button
          type="button"
          aria-pressed={forYou}
          data-testid="show-for-you"
          className={`${tab(forYou)} ${forYou ? "" : "text-brand-400"}`}
          onClick={onForYou}
        >
          For you
          {forYouCount > 0 && (
            <span className="ml-1.5 rounded-full bg-brand-600/20 px-1.5 font-mono text-[12px] text-brand-400">
              {forYouCount}
            </span>
          )}
        </button>
      )}
    </div>
  );
}
