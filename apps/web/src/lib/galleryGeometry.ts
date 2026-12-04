import { imageDimensions, type ImageDimensionsByUrl } from "@commune/shared";

export function galleryRatio(url: string, dimensions?: ImageDimensionsByUrl) {
  const size = imageDimensions(url, dimensions);
  return size ? size.width / size.height : 2;
}

export function isGalleryCarousel(count: number, mobile: boolean, mobileCarouselFrom = 3) {
  return count >= (mobile ? mobileCarouselFrom : 5);
}
