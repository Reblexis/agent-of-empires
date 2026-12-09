import type { PastedImage } from "../lib/usePastedImages";

/** Thumbnails of the images pasted into a field, inside it above the text (docs/guides/web/dashboard.md). */
export function PastedImageChips({ images, onRemove }: { images: PastedImage[]; onRemove: (key: number) => void }) {
  if (images.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2 px-2 pt-2" data-testid="pasted-images">
      {images.map((image, n) => (
        <div
          key={image.key}
          data-testid="pasted-image"
          data-status={image.status}
          className={`relative h-14 w-[84px] overflow-hidden rounded-lg border bg-surface-850 ${image.status === "failed" ? "border-status-error" : "border-surface-700"}`}
        >
          <img
            src={image.preview}
            alt={`Pasted image ${n + 1}${image.status === "uploading" ? ", uploading" : image.status === "failed" ? ", not uploaded" : ""}`}
            className={`block h-full w-full object-cover object-left transition-opacity duration-300 ease-out ${image.status === "ready" ? "" : "opacity-35"}`}
          />
          {image.status === "uploading" && (
            <span
              aria-hidden
              className="absolute left-1/2 top-1/2 -ml-[9px] -mt-[9px] h-[18px] w-[18px] animate-spin rounded-full border-2 border-text-primary/25 border-t-text-primary"
            />
          )}
          {image.status === "failed" && (
            <span className="absolute inset-x-0 bottom-0 bg-surface-950/80 px-1 text-center font-mono text-[10px] text-status-error">
              Failed
            </span>
          )}
          <button
            type="button"
            aria-label={`Remove image ${n + 1}`}
            onClick={() => onRemove(image.key)}
            className="absolute right-[3px] top-[3px] grid h-5 w-5 cursor-pointer place-items-center rounded-full border border-surface-600 bg-surface-950/80 text-text-primary transition-colors duration-200 ease-out before:absolute before:-inset-2 before:content-[''] hover:bg-surface-700"
          >
            <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
              <path d="M1 1l6 6M7 1L1 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      ))}
    </div>
  );
}
