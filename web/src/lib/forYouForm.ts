// The attachment is untrusted. Only the dashboard chooses the destination,
// attachment revision, message prefix and when to offer a submission.
export function formFields(rows: unknown): Record<string, string | boolean> {
  const invalid = new Error("Check the form names, values and size. Nothing sent.");
  if (!Array.isArray(rows) || !rows.length || rows.length > 128) throw invalid;
  const fields: Record<string, string | boolean> = Object.create(null);
  const bytes = new TextEncoder();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 2) throw invalid;
    const [key, value] = row;
    if (
      typeof key !== "string" ||
      !/^[a-zA-Z0-9._: -]{1,80}$/.test(key) ||
      !key.trim() ||
      key in fields ||
      (typeof value !== "boolean" &&
        (typeof value !== "string" || value.length > 2048 || bytes.encode(value).length > 2048))
    )
      throw invalid;
    fields[key] = value;
  }
  if (bytes.encode(JSON.stringify(fields)).length > 8192) throw invalid;
  return fields;
}

/** Whether a document asks for a reply. */
export const hasReplyForm = (html: string) =>
  /<(?:input|select|textarea)\b[^<>]*\sdata-aoe-reply(?=[\s=/>])/i.test(html);

// No shared response listener. Only the viewer of this mounted card gets
// the single-use port. Neither the draft nor any session metadata crosses it.
export async function collectForm(viewer: Window) {
  const { port1, port2 } = new MessageChannel();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const rows = await new Promise<unknown>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error("Form unavailable. Nothing sent.")), 3000);
      port1.onmessage = (e) => resolve(e.data);
      viewer.postMessage("aoe-read-form-v1", "*", [port2]);
    });
    return formFields(rows);
  } finally {
    clearTimeout(timeout);
    port1.close();
  }
}

export function reviewForm(title: string, text: string, fields: ReturnType<typeof formFields>) {
  // Native prompts can truncate long messages. Keep each page short and
  // require explicit confirmation on the last one.
  const body = [title, text, ...Object.entries(fields).map(([name, value]) => name + " = " + JSON.stringify(value))]
    .filter(Boolean)
    .join("\n");
  for (let offset = 0; offset < body.length; offset += 600) {
    const last = offset + 600 >= body.length;
    if (
      !window.confirm(
        (last ? "Send this reply?" : "Review reply (continued on next page)") +
          "\n\n" +
          body.slice(offset, offset + 600),
      )
    )
      return false;
  }
  return true;
}

// Tab storage only. The key comes from the mounted card, never from iframe data.
// This path is independent of the reply channel and the synced UI preferences.
export function formDraftKey(owner: string, postedAt: string, revision: string) {
  return "aoe.formDraft.v1." + JSON.stringify([owner, postedAt, revision]);
}

export function saveFormDraft(key: string, rows: unknown) {
  try {
    if (rows === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(formFields(rows)));
  } catch {
    // Invalid edits must not resurrect a previous, apparently valid answer.
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* Tab storage unavailable. */
    }
  }
}

export function readFormDraft(key: string) {
  try {
    const saved = sessionStorage.getItem(key);
    return saved ? formFields(Object.entries(JSON.parse(saved))) : null;
  } catch {
    return null;
  }
}
