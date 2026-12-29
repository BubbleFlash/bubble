import sharp from "sharp";
import { BANNER_ASPECT, MAX_IMAGE_BYTES, imagePreviewWidths, profileCropRect, type ImageDimensions, type ImagePreviewKind, type ProfileCrop } from "@commune/shared";
import { AppError, badRequest } from "../utils/errors.js";
import { logger } from "../config/logger.js";

export const imagePreviewKey = (canonicalFile: string, width: number) => `uploads/previews/${canonicalFile}-${width}.webp`;

let active = 0;
let cropping = 0;

/** Extract the same rectangle from every frame. Bound work by the total decoded area. */
export async function cropProfileAnimation(buffer: Buffer, kind: ImagePreviewKind, crop: ProfileCrop) {
  if (cropping >= 2) throw new AppError(429, "Animation processing busy");
  cropping++;
  try {
    const limitInputPixels = 60_000_000;
    const image = sharp(buffer, { animated: true, limitInputPixels });
    const meta = await image.metadata();
    const height = meta.pageHeight ?? meta.height;
    if (meta.format !== "gif" && (meta.format !== "webp" || (meta.pages ?? 1) < 2))
      throw badRequest("Invalid animation crop");
    if ((meta.pages ?? 1) > 1000 || meta.width * meta.height > limitInputPixels)
      throw badRequest("Animation too large to crop");
    const rect = profileCropRect(meta.width, height, crop, kind === "avatar" ? 1 : BANNER_ASPECT);
    if (rect.width === meta.width && rect.height === height) return buffer;
    const cropped = image.extract(rect);
    const encoder = meta.format === "webp"
      ? cropped.webp({ quality: 92, alphaQuality: 100, effort: 3, loop: meta.loop, delay: meta.delay })
      : cropped.gif({ keepDuplicateFrames: true });
    const bytes = await encoder.timeout({ seconds: 15 }).toBuffer();
    if (bytes.length > MAX_IMAGE_BYTES) throw badRequest("Cropped animation exceeds 10 MB");
    return bytes;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw badRequest("Could not crop animation");
  } finally {
    cropping--;
  }
}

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
