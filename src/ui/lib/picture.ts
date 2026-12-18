// Crops centred ("cover") to a square PNG data URL. Runs in the webview: never sends the original anywhere.
import { GROUP_IMAGE_SIZE } from "../../shared/colours";

export const PICTURE_TYPES = "image/png,image/jpeg,image/webp,image/gif";

export async function squarePicture(file: Blob): Promise<string> {
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml") throw new Error("Use a PNG, JPEG, WebP or GIF picture.");
  if (file.size > 20_000_000) throw new Error("That picture is too big (over 20 MB).");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Couldn't read that picture.");
  }
  const side = Math.min(bitmap.width, bitmap.height);
  const size = GROUP_IMAGE_SIZE;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Couldn't read that picture.");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  bitmap.close();
  return canvas.toDataURL("image/png");
}
