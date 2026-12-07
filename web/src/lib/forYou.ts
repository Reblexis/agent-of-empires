/** An answer from the queue names the item it answers, so the agent knows what it replies to
 *  (docs/guides/session-for-you.md). */
export function answerMessage(line: string, answer: string): string {
  return `Re "${line}": ${answer}`;
}
