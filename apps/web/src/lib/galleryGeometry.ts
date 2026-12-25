import { imageDimensions, type ImageDimensionsByUrl } from "@commune/shared";

export function galleryRatio(url: string, dimensions?: ImageDimensionsByUrl) {
  const size = imageDimensions(url, dimensions);
  return size ? size.width / size.height : 2;
}

export function landscapeRatios(images: string[], dimensions?: ImageDimensionsByUrl, measured?: Record<string, number>) {
  const ratios = images.map(url => {
    const size = imageDimensions(url, dimensions);
    return size ? size.width / size.height : measured?.[url] ?? 0;
  });
  return ratios.every(ratio => ratio > 1 && Number.isFinite(ratio)) ? ratios : undefined;
}

export function landscapeGridRows(ratios: number[]) {
  return ratios.length === 2 ? [ratios] : [ratios.slice(0, 2), ratios.slice(2)];
}

export const GALLERY_GAP = 4;

/** Fit the two stacked photos beside the first photo, including the gap between them. */
export function landscapeStackedColumn(ratios: number[]) {
  const [first, middle, last] = ratios as [number, number, number];
  const stacked = 1 / (1 / middle + 1 / last);
  return { share: stacked / (first + stacked), inset: GALLERY_GAP * (first + 1) };
}

export function isGalleryCarousel(count: number, mobile: boolean, mobileCarouselFrom = 3) {
  return count >= (mobile ? mobileCarouselFrom : 5);
}
