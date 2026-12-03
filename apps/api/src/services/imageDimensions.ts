import { imageDimensions, uploadUrlSchema, type ImageDimensions, type ImageDimensionsByUrl } from "@commune/shared";
import { StoredImageDimensions } from "../models/StoredImageDimensions.js";

type Attachments = { imageUrls?: string[]; imageUrl?: string | null };

export function attachmentUrls({ imageUrls, imageUrl }: Attachments) {
  return imageUrls?.length ? imageUrls : imageUrl ? [imageUrl] : [];
}

export function needsImageDimensions(url: string) {
  return !imageDimensions(url) && uploadUrlSchema.safeParse(url).success;
}

export async function loadImageDimensions(items: Attachments[]) {
  const urls = [...new Set(items.flatMap(attachmentUrls).filter(needsImageDimensions))];
  if (!urls.length) return new Map<string, ImageDimensions>();
  const dimensions = await StoredImageDimensions.find({ _id: { $in: urls } }).lean();
  return new Map(dimensions.map(({ _id, width, height }) => [_id, { width, height }]));
}

export function dimensionsFor(item: Attachments, known: Map<string, ImageDimensions>): ImageDimensionsByUrl | undefined {
  const entries = attachmentUrls(item).flatMap(url => {
    const size = known.get(url);
    return size ? [[url, size] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}
