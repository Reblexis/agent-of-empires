import type { SentRow } from "../components/SentMarker";
import { submissionId } from "../hooks/useFollowUps";
import { resend, takeBack, UNCONFIRMED, type Waiting } from "./waitingQueue";

/** How a message kept on this device shows, in For you and in Terminal. `putBack` gets the words of one taken back
 *  to change it. */
export function waitingRow(row: Waiting, putBack: (row: Waiting) => void): SentRow {
  const base = { key: row.id, text: row.text, n: row.card?.n ?? 0, at: row.at };
  if (row.state === "waiting") {
    // Once a try has started the message may have arrived; a form's fields cannot be put back.
    if (row.tried_at) return { ...base, state: "waiting" };
    return {
      ...base,
      state: "waiting",
      onChange: row.card?.html_revision
        ? undefined
        : () => {
            const back = takeBack(row.id);
            if (back) putBack(back);
          },
      onDismiss: () => void takeBack(row.id),
    };
  }
  const closed = row.card && (row.why === "card_closed" || row.why === "form_stale");
  return {
    ...base,
    state: row.why === UNCONFIRMED ? "unknown" : "failed",
    why: closed ? "The card is closed" : row.why === UNCONFIRMED ? undefined : row.why,
    retryLabel: closed ? "Send as message" : undefined,
    onRetry: () => resend(row.id, submissionId()),
    onDismiss: () => void takeBack(row.id),
  };
}
