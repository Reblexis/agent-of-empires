import { useEffect } from "react";
import { applyLook } from "../lib/look";
import { THEME_CHANGED_EVENT } from "../lib/theme";
import { listen } from "./domEvents";
import { useWebSettings } from "./useWebSettings";

/** How often the clock is read for the automatic day/evening tone. */
const TONE_CHECK_MS = 60_000;

/** Keeps <html> marked with the chosen look, across theme repaints and the day/evening boundary. */
export function useLook(): void {
  const { settings } = useWebSettings();
  const { look, lookTone, lookTerminal } = settings;
  useEffect(() => {
    const apply = () => applyLook(look, lookTone, lookTerminal);
    apply();
    // A theme repaint resets color-scheme; the look owns it while active.
    const stop = listen(apply, [window, THEME_CHANGED_EVENT]);
    const timer = window.setInterval(apply, TONE_CHECK_MS);
    return () => {
      stop();
      window.clearInterval(timer);
    };
  }, [look, lookTone, lookTerminal]);
}
