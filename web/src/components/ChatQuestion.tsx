import { useState } from "react";

import type { ChatQuestion as Question } from "../lib/api";

/** A question Codex asked in its terminal, answered from Chat (docs/guides/web/terminal.md, "Chat"). */
export function ChatQuestion({
  question,
  count,
  busy,
  error,
  answer,
  onShowTerminal,
}: {
  question: Question;
  count: number;
  busy: boolean;
  error: string | null;
  answer: (choice: { option: number } | { text: string }) => void;
  onShowTerminal: () => void;
}) {
  const [text, setText] = useState("");
  return (
    <section
      aria-label="Question from Codex"
      data-testid="chat-question"
      className="mb-2 rounded-lg border border-status-error/60 bg-status-error/10 px-3 py-2.5"
    >
      {count > 1 && <p className="mb-1 text-xs text-text-secondary">1 of {count} questions</p>}
      <p className="break-words text-[14px] font-semibold leading-snug text-text-primary max-[659px]:text-[17px]">
        {question.title}
      </p>
      <div className="mt-2 flex max-h-[40dvh] flex-col gap-1.5 overflow-y-auto">
        {question.options.map((option, i) => (
          <button
            key={i}
            type="button"
            disabled={busy}
            onClick={() => answer({ option: i })}
            className="flex min-h-11 shrink-0 cursor-pointer items-center rounded-md border border-surface-600 bg-surface-900 px-3 py-2 text-left text-sm text-text-primary transition-colors max-[659px]:text-[15px] hover:border-brand-600 hover:bg-brand-600/10 disabled:opacity-50"
          >
            <span className="min-w-0 break-words">{option}</span>
          </button>
        ))}
      </div>
      <form
        className="mt-1.5 flex items-end gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) answer({ text: text.trim() });
        }}
      >
        <input
          aria-label="Another answer"
          value={text}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          placeholder="Another answer"
          className="h-11 min-w-0 flex-1 rounded-md border border-surface-700 bg-surface-950 px-3 text-base text-text-primary placeholder:text-text-dim focus:border-brand-600 focus:outline-none"
        />
        <button
          type="submit"
          disabled={busy || !text.trim()}
          className="h-11 cursor-pointer rounded-md bg-brand-600 px-3 text-sm font-medium text-surface-950 disabled:opacity-50"
        >
          Answer
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-1.5 text-xs text-status-error">
          {error}{" "}
          <button type="button" className="underline" onClick={onShowTerminal}>
            Open Terminal
          </button>
        </p>
      )}
    </section>
  );
}
