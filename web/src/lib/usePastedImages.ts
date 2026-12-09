import { useCallback, useEffect, useRef, useState } from "react";
import { escapePastePath } from "../components/live-terminal/keySequences";
import { pasteImage } from "./api";
import { shrinkImage } from "./shrinkImage";

/** One image pasted into a field that sends to a session (docs/guides/web/dashboard.md). */
export interface PastedImage {
  key: number;
  /** Object URL of the pasted file, for the thumbnail. */
  preview: string;
  status: "uploading" | "ready" | "failed";
  /** Where the session can read it, once uploaded. */
  path?: string;
}

/** The image files a paste or drop carries. */
export function imagesOf(data: DataTransfer | null): File[] {
  return Array.from(data?.items ?? [])
    .filter((it) => it.kind === "file")
    .map((it) => it.getAsFile())
    .filter((f): f is File => f != null && f.type.startsWith("image/"));
}

/** The message as sent: the text, then each uploaded image's path. */
export function withImagePaths(text: string, images: PastedImage[]): string {
  const paths = images.filter((i) => i.status === "ready" && i.path).map((i) => escapePastePath(i.path!));
  return [text.trim(), ...paths].filter(Boolean).join(" ");
}

/** Pasted images of one field: uploads each at once into the session's `.aoe-pasted-images/`. */
export function usePastedImages(sessionId: string) {
  const [images, setImages] = useState<PastedImage[]>([]);
  const next = useRef(0);
  const urls = useRef(new Set<string>());

  useEffect(() => {
    const live = urls.current;
    return () => live.forEach((u) => URL.revokeObjectURL(u));
  }, []);

  const add = useCallback(
    (files: File[]) => {
      for (const file of files) {
        const key = next.current++;
        const preview = URL.createObjectURL(file);
        urls.current.add(preview);
        setImages((list) => [...list, { key, preview, status: "uploading" }]);
        void shrinkImage(file)
          .then((small) => pasteImage(sessionId, small))
          .catch(() => null)
          .then((path) =>
            setImages((list) =>
              list.map((i) =>
                i.key === key ? { ...i, status: path ? "ready" : "failed", path: path ?? undefined } : i,
              ),
            ),
          );
      }
    },
    [sessionId],
  );

  /** Paste handler: takes the images and leaves a text paste to the field. */
  const onPaste = useCallback(
    (e: React.ClipboardEvent) => {
      const files = imagesOf(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      add(files);
    },
    [add],
  );

  const remove = useCallback((key: number) => {
    setImages((list) => {
      const gone = list.find((i) => i.key === key);
      if (gone) {
        URL.revokeObjectURL(gone.preview);
        urls.current.delete(gone.preview);
      }
      return list.filter((i) => i.key !== key);
    });
  }, []);

  const clear = useCallback(() => {
    setImages((list) => {
      list.forEach((i) => {
        URL.revokeObjectURL(i.preview);
        urls.current.delete(i.preview);
      });
      return [];
    });
  }, []);

  const uploading = images.some((i) => i.status === "uploading");
  const ready = images.some((i) => i.status === "ready");
  return { images, add, onPaste, remove, clear, uploading, ready };
}
