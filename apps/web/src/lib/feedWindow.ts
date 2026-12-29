import type { CommentDTO, MusicTrackDTO, PostDTO, RepostPreviewDTO } from "@commune/shared";
import type { ImageDraftStore } from "../hooks/useImageDraft";
import type { FeedType } from "../hooks/usePosts";
import { createContext } from "react";
import { galleryRatio, GALLERY_GAP, isGalleryCarousel, landscapeGridRows, landscapeRatios, landscapeStackedColumn } from "./galleryGeometry";
import { firstLink, youtubeId } from "./linkContent";

export type FeedCardState = {
  commentsOpen?: boolean;
  commentsMounted?: boolean;
  content?: string;
  replying?: CommentDTO;
  tracks?: MusicTrackDTO[];
  images?: ImageDraftStore;
  expanded?: boolean;
  slideUrl?: string;
  galleryRatios?: Record<string, number>;
  revealed?: boolean;
  editor?: FeedEditorDraft;
};

export type FeedEditorDraft = {
  content?: string;
  adult?: boolean;
  hideAuthor?: boolean;
  photos?: string[];
  music?: PostDTO["musicAttachments"];
  newMusic?: MusicTrackDTO[];
  images?: ImageDraftStore;
};

export type FeedAnchor = { id: string; offset: number; index: number };
export type FeedMeasurements = { width: number; mobileGallery?: boolean; heights: Map<string, {
  key: string;
  height: number;
}> };

export function feedContentKey(post: PostDTO) {
  return JSON.stringify([post.content, post.imageUrls ?? post.imageUrl, post.imageDimensions, post.adult, post.pinned,
    post.author.displayName, post.community?.name, post.repost, post.musicAttachments.length]);
}

export function feedHeightKey(post: PostDTO, state?: FeedCardState) {
  return JSON.stringify([feedContentKey(post), state?.expanded, state?.commentsOpen,
    state?.revealed, state?.editor !== undefined]);
}

export function createFeedSession() {
  const cards = new Map<string, FeedCardState>();
  const history = new Map<string, { tab: FeedType; anchor: FeedAnchor | null }>();
  const measurements: Record<FeedType, FeedMeasurements> = {
    all: { width: 0, heights: new Map() },
    following: { width: 0, heights: new Map() },
  };
  return {
    cards,
    history,
    measurements,
    remember(key: string, tab: FeedType, anchor: FeedAnchor | null) {
      history.delete(key);
      history.set(key, { tab, anchor });
      if (history.size > 16) history.delete(history.keys().next().value!);
    },
    dispose() {
      for (const card of cards.values()) {
        card.images?.dispose();
        card.editor?.images?.dispose();
      }
      cards.clear();
      history.clear();
      for (const measurement of Object.values(measurements)) measurement.heights.clear();
    },
  };
}

export type FeedSession = ReturnType<typeof createFeedSession>;
export const FeedSessionContext = createContext<FeedSession | null>(null);

function previewHeight(text: string, width: number) {
  const href = firstLink(text);
  if (!href) return 0;
  return 16 + (youtubeId(href) ? Math.max(202, Math.min(560, width) * 9 / 16) : 110);
}

function photoHeight(pictures: string[], width: number, dimensions: PostDTO["imageDimensions"], mobile: boolean, mobileCarouselFrom?: number, measured?: Record<string, number>) {
  if (!pictures.length) return 0;
  if (pictures.length === 1) return Math.min(540, width / galleryRatio(pictures[0]!, dimensions)) + 10;
  const carousel = isGalleryCarousel(pictures.length, mobile, mobileCarouselFrom);
  const landscape = landscapeRatios(pictures, dimensions, carousel ? undefined : measured);
  if (carousel)
    return Math.min(540, width / (landscape ? Math.max(...landscape) : galleryRatio(pictures[0]!, dimensions))) + 10;
  if (landscape) {
    if (landscape.length === 3) {
      const { share, inset } = landscapeStackedColumn(landscape);
      const sideWidth = Math.max(1, (width - inset) * share);
      return Math.max((width - GALLERY_GAP - sideWidth) / landscape[0]!, sideWidth / landscape[1]! + sideWidth / landscape[2]! + GALLERY_GAP) + 10;
    }
    const rows = landscapeGridRows(landscape);
    return rows.reduce((height, row) => height +
      Math.max(0, width - GALLERY_GAP * (row.length - 1)) / row.reduce((sum, ratio) => sum + ratio, 0), 0) + GALLERY_GAP * (rows.length - 1) + 10;
  }
  return Math.ceil(pictures.length / 2) * 184 + 6;
}

function repostHeight(repost: RepostPreviewDTO | undefined, width: number, mobile: boolean): number {
  if (!repost) return 0;
  if (repost.kind === "link" || repost.kind === "unavailable") return 45;
  const previewWidth = Math.max(0, width - 26);
  return 150 + previewHeight(repost.content, previewWidth) +
    photoHeight(repost.imageUrls ?? [], previewWidth, repost.imageDimensions, mobile, repost.kind === "comment" ? 2 : undefined) +
    (repost.musicAttachments?.length ?? 0) * 55 +
    (repost.kind === "post" ? repostHeight(repost.repost, previewWidth, mobile) : 0);
}

export const FEED_GAP = 12;

function estimate(post: PostDTO, width: number, mobile: boolean, state?: FeedCardState) {
  const lines = (post.content ?? "")
    .split("\n")
    .reduce(
      (sum, line) => sum + Math.max(1, Math.ceil(line.length / Math.max(20, (width - 26) / 7))),
      0,
    );
  const pictures = post.imageUrls?.length ? post.imageUrls : post.imageUrl ? [post.imageUrl] : [];
  const imageWidth = Math.max(0, width - 26);
  return (
    96 + FEED_GAP +
    Math.min(10, lines) * 20 +
    photoHeight(pictures, imageWidth, post.imageDimensions, mobile, undefined, state?.galleryRatios) +
    previewHeight(post.content, imageWidth) +
    repostHeight(post.repost, imageWidth, mobile) +
    (post.musicAttachments?.length ?? 0) * 55
  );
}

/** Prefix sums over row heights, including the trailing row gap. */
export class FeedGeometry {
  readonly indices = new Map<string, number>();
  readonly ids: string[];
  private readonly sums: Float64Array;
  private readonly heights: Float64Array;

  constructor(posts: PostDTO[], measurement: FeedMeasurements, cards: FeedSession["cards"]) {
    const mobile = measurement.mobileGallery ?? window.matchMedia("(max-width: 600px)").matches;
    this.ids = posts.map(post => post.id);
    this.heights = new Float64Array(posts.length);
    this.sums = new Float64Array(posts.length + 1);
    posts.forEach((post, index) => {
      this.indices.set(post.id, index);
      const cached = measurement.heights.get(post.id);
      const state = cards.get(post.id);
      this.heights[index] = cached && cached.key === feedHeightKey(post, state)
        ? cached.height : estimate(post, measurement.width || 500, mobile, state);
      const node = index + 1;
      this.sums[node] = this.sums[node]! + this.heights[index]!;
      const parent = node + (node & -node);
      if (parent < this.sums.length) this.sums[parent] = this.sums[parent]! + this.sums[node]!;
    });
  }

  height(index: number) {
    return this.heights[index]!;
  }

  offset(end: number) {
    let result = 0;
    for (let node = end; node > 0; node -= node & -node) result += this.sums[node]!;
    return result;
  }

  measure(index: number, height: number) {
    const delta = height - this.heights[index]!;
    this.heights[index] = height;
    for (let node = index + 1; node < this.sums.length; node += node & -node)
      this.sums[node] = this.sums[node]! + delta;
    return delta;
  }

  indexAt(offset: number) {
    let index = 0;
    let remaining = Math.max(0, offset);
    for (let step = 2 ** Math.floor(Math.log2(this.sums.length)); step >= 1; step /= 2) {
      const next = index + step;
      if (next >= this.sums.length || this.sums[next]! > remaining) continue;
      remaining -= this.sums[next]!;
      index = next;
    }
    return Math.min(this.heights.length - 1, index);
  }
}
