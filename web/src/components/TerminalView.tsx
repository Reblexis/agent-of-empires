import { canChat } from "../lib/session";
import { type Ref, useEffect, useCallback, useImperativeHandle, useState } from "react";
import { useIsCoarsePointer } from "../hooks/useIsCoarsePointer";
import { safeGetItem, safeSetItem } from "../lib/safeStorage";
import type { SessionResponse } from "../lib/types";
import { LiveTerminalView } from "./LiveTerminalView";
import { PhoneViewSwitch } from "./PhoneViewSwitch";
import { ReadingPane } from "./ReadingPane";

interface Props {
  session: SessionResponse;
  active?: boolean;
  readOnly?: boolean;
  workspaceForYou?: boolean;
  chooseView?: Ref<(read: boolean) => void>;
  onShowForYou?: () => void;
}

export const PHONE_VIEW_KEY = "aoe-phone-session-view";

export function TerminalView({ session, active = true, readOnly, workspaceForYou, onShowForYou, chooseView }: Props) {
  const coarse = useIsCoarsePointer();
  const [reading, setReading] = useState(() => safeGetItem(PHONE_VIEW_KEY) !== "terminal");
  const supported = canChat(session);
  const chat = supported && reading;
  const choose = useCallback((next: boolean) => {
    setReading(next);
    safeSetItem(PHONE_VIEW_KEY, next ? "read" : "terminal");
  }, []);
  useEffect(() => {
    if (!active || !supported) return;
    const show = () => choose(true);
    window.addEventListener("aoe:show-chat", show);
    return () => window.removeEventListener("aoe:show-chat", show);
  }, [active, supported, choose]);
  useImperativeHandle(chooseView, () => choose);
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface-900">
      {(supported || coarse) && (
        <div className="flex shrink-0 items-center justify-end border-b border-surface-700/50 px-3 py-1">
          <span
            className="mr-auto min-w-0 truncate pr-2 text-[13px] font-medium text-text-primary"
            title={session.title}
          >
            {session.title}
          </span>
          <PhoneViewSwitch
            reading={chat}
            onRead={supported ? () => choose(true) : undefined}
            onTerminal={() => choose(false)}
            onForYou={coarse && !workspaceForYou ? onShowForYou : undefined}
            forYouCount={session.for_you}
          />
        </div>
      )}
      {supported && (
        <div className={chat ? "min-h-0 flex-1" : "hidden"}>
          <ReadingPane
            key={session.id}
            sessionId={session.id}
            active={active && chat}
            readOnly={readOnly}
            tool={session.tool}
            idle={session.status === "Idle"}
            running={session.status === "Running"}
            waiting={session.status === "Waiting"}
            onShowTerminal={() => choose(false)}
            onUnavailable={() => setReading(false)}
          />
        </div>
      )}
      {!chat && <LiveTerminalView session={session} active={active} />}
    </div>
  );
}
