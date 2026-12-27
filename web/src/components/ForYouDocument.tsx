import { useEffect, useState, type CSSProperties, type RefObject } from "react";
import { getForYouHtml, getGlobalForYou, type GlobalForYouItem } from "../lib/api";
import { hasReplyForm } from "../lib/forYouForm";

/** The only place an attached document runs: the card and its own window give it the same sandbox. */
export function DocumentFrame({
  html,
  title,
  className,
  style,
  frame,
}: {
  html: string;
  title: string;
  className: string;
  style?: CSSProperties;
  frame?: RefObject<HTMLIFrameElement | null>;
}) {
  return (
    <iframe
      style={style}
      ref={frame}
      title={title}
      src="/assets/for-you.html"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className={`block w-full border-0 ${className}`}
      onLoad={(event) => event.currentTarget.contentWindow?.postMessage(html, "*")}
    />
  );
}

/** A card's document alone in a window. It only shows: answers stay on the card. */
export function ForYouDocument({ sessionId, revision }: { sessionId: string; revision: string }) {
  const [html, setHtml] = useState<string | null>();
  const [card, setCard] = useState<GlobalForYouItem>();
  useEffect(() => {
    const controller = new AbortController();
    void getForYouHtml(sessionId, revision, controller.signal).then((text) => {
      if (!controller.signal.aborted) setHtml(text);
    });
    void getGlobalForYou(controller.signal).then((queue) => {
      if (controller.signal.aborted) return;
      setCard(queue?.items.find((i) => i.session_id === sessionId && i.html_revision === revision));
    });
    return () => controller.abort();
  }, [sessionId, revision]);
  const title = card?.line ?? "Document";
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <main className="flex h-dvh flex-col bg-surface-900 pt-[env(safe-area-inset-top)] text-text-secondary">
      <header className="flex min-h-10 shrink-0 items-center gap-2 border-b border-surface-700/60 px-3 text-xs">
        <h1 className="min-w-0 flex-1 truncate font-medium text-text-primary">{title}</h1>
        {card && (
          <span className="shrink-0 font-mono text-text-dim">
            {card.session_title} #{card.n}
          </span>
        )}
      </header>
      {html && hasReplyForm(html) && (
        <p className="shrink-0 px-3 py-2 text-[13px] text-status-waiting">
          Answer on the card. What you fill in here is not sent.
        </p>
      )}
      {html === null && <p className="px-3 py-3 text-[13px]">This document is no longer available.</p>}
      {html && <DocumentFrame html={html} title={title} className="min-h-0 flex-1" />}
    </main>
  );
}
