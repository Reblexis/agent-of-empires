/** The upload refuses an image over 5 MB (docs/guides/web/terminal.md); a phone photo is often larger. */
export const SHRINK_OVER_BYTES = 4 * 1024 * 1024;
const MAX_SIDE = 2400;

/** The scale that brings the longer side to `MAX_SIDE`, never above 1. */
export function shrinkScale(width: number, height: number): number {
  const longer = Math.max(width, height);
  return longer > MAX_SIDE ? MAX_SIDE / longer : 1;
}

/**
 * An image the upload accepts: `file` itself when small enough, otherwise a JPEG scaled to at most 2400 px. A file
 * the browser cannot decode is returned as it is, for the server to accept or refuse.
 */
export async function shrinkImage(file: File): Promise<File> {
  if (file.size <= SHRINK_OVER_BYTES || typeof createImageBitmap !== "function") return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = shrinkScale(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}
