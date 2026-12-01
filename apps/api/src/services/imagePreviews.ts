import sharp from "sharp";
import { imagePreviewWidths, type ImageDimensions, type ImagePreviewKind } from "@commune/shared";
import { logger } from "../config/logger.js";

export const imagePreviewKey = (canonicalFile: string, width: number) => `uploads/previews/${canonicalFile}-${width}.webp`;

let active = 0;

/** Optional work on upload. Keep decoder memory bounded and prefer the original under load. */
export async function prepareImagePreviews(buffer: Buffer, kind: ImagePreviewKind, allowEncoding = true) {
  const encode = allowEncoding && active < 2;
  if (!encode && kind !== "post") return undefined;
  if (encode) active++;
  try {
    const image = sharp(buffer, { limitInputPixels: 12_000_000, autoOrient: true });
    const metadata = await image.metadata();
    const size = orientedImageDimensions(metadata);
    if (!size) return undefined;
    const { width, height } = size;
    // libvips may expose only the first APNG frame.
    if (!allowEncoding || (metadata.pages ?? 1) > 1 || (metadata.format === "png" && buffer.includes("acTL")))
      return kind === "post" ? { mask: 0, width, height, variants: [] } : undefined;
    let mask = 0;
    const variants: { target: number; bytes: Buffer }[] = [];
    const widths = imagePreviewWidths[kind];
    for (const [index, target] of encode ? widths.entries() : []) {
      if (width <= target) continue;
      try {
        const preview = await image.clone().resize({ width: target, withoutEnlargement: true })
          .webp({ quality: 82 }).toBuffer();
        if (preview.length >= buffer.length) continue;
        variants.push({ target, bytes: preview });
        mask |= 1 << index;
      } catch (error) {
        logger.warn({ err: error, width: target }, "Image preview could not be prepared");
      }
    }
    return mask || kind === "post" ? { mask, width, height, variants } : undefined;
  } catch (error) {
    logger.warn({ err: error }, "Image previews skipped");
    return undefined;
  } finally {
    if (encode) active--;
  }
}

export function orientedImageDimensions(metadata: sharp.Metadata): ImageDimensions | undefined {
  const { width, height } = metadata.autoOrient;
  const frameHeight = metadata.pageHeight ?? height;
  if (width < 1 || frameHeight < 1 || width > 99_999 || frameHeight > 99_999 || width * frameHeight > 12_000_000)
    return undefined;
  return { width, height: frameHeight };
}
