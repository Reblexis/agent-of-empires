import { MessageSquare, SquareTerminal } from "lucide-react";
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
  /** Left out when the session has unsupported transcript format. */
  onRead?: () => void;
  onTerminal: () => void;
  onForYou?: () => void;
  className?: string;
}) {
  const tab = (on: boolean) =>
    `inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] transition-colors ${on ? "bg-surface-800 font-medium text-text-primary" : "text-text-secondary"}`;
  return (
    <div role="group" aria-label="View" className={`inline-flex shrink-0 gap-1 ${className}`}>
      {onRead && (
        <button
          type="button"
          aria-pressed={reading && !forYou}
          data-testid="terminal-show-reading"
          className={tab(reading && !forYou)}
          onClick={onRead}
        >
          <MessageSquare size={15} aria-hidden />
          Chat
        </button>
      )}
      <button
        type="button"
        aria-pressed={!reading && !forYou}
        data-testid="reading-show-terminal"
        className={tab(!reading && !forYou)}
        onClick={onTerminal}
      >
        <SquareTerminal size={15} aria-hidden />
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
