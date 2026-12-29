import { type CSSProperties, memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { PostDTO } from "@commune/shared";
import PostCard from "./PostCard";
import {
  FEED_GAP,
  FeedGeometry,
  feedContentKey,
  feedHeightKey,
  type FeedAnchor,
  type FeedCardState,
  type FeedMeasurements,
  type FeedSession,
} from "../lib/feedWindow";
import { getPageScroller } from "../lib/scrollToTop";
import { FEED_SCROLL_RESET } from "../lib/feedNavigation";

const focusable = 'a[href], button, input, textarea, select, [tabindex]:not([tabindex="-1"])';
const overscanOverride = import.meta.env.VITE_FEED_OVERSCAN;

type DisclosureAnchor = {
  row: HTMLElement;
  region: HTMLElement;
  trigger?: HTMLElement;
  height: number;
  offset: number;
};

function rowControls(row: HTMLElement) {
  return [...row.querySelectorAll<HTMLElement>(focusable)].filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(":disabled") &&
      !element.closest("[inert], [hidden]") &&
      element.getClientRects().length > 0,
  );
}

const Row = memo(function Row({
  post,
  height,
  session,
  pinTarget,
  attach,
  onDisclosureToggle,
}: {
  post: PostDTO;
  height: number;
  session: FeedSession;
  pinTarget?: string;
  attach: (id: string, node: HTMLDivElement | null, state: FeedCardState) => void;
  onDisclosureToggle: (region: HTMLElement, trigger?: HTMLElement) => void;
}) {
  const [state] = useState(() => session.cards.get(post.id) ?? {});
  const ref = useCallback(
    (node: HTMLDivElement | null) => attach(post.id, node, state),
    [attach, post.id, state],
  );
  return (
    <div className="feed-window-row" data-feed-row={post.id} ref={ref} style={{ height }}>
      <div className="feed-window-row__content">
        <PostCard post={post} inlineComments pinTarget={pinTarget} retained={state} onDisclosureToggle={onDisclosureToggle} />
      </div>
    </div>
  );
});

export default function FeedWindow({
  posts,
  pinTarget,
  session,
  measurement,
  restore,
  remember,
}: {
  posts: PostDTO[];
  pinTarget?: string;
  session: FeedSession;
  measurement: FeedMeasurements;
  restore: FeedAnchor | null;
  remember: (anchor: FeedAnchor | null) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const measuredRows = useRef(new WeakSet<HTMLElement>());
  const observer = useRef<ResizeObserver>();
  const disclosure = useRef<DisclosureAnchor>();
  const motion = useRef<{ scroller: Element; position: number; direction: number; time: number }>();
  const pendingRestore = useRef(restore);
  const activeEmbed = useRef<HTMLIFrameElement>();
  const previousGeometry = useRef<FeedGeometry>();
  const previousMeasurement = useRef<FeedMeasurements>();
  const currentPosts = useRef(posts);
  const lastAnchor = useRef<FeedAnchor | null>(null);
  const [layoutMeasurement, refreshLayoutMeasurement] = useState(measurement);
  const geometry = useMemo(() => {
    const previous = previousGeometry.current;
    // Updating a reaction or a comment changes DTO identity without changing positions.
    if (
      previous &&
      previousMeasurement.current === layoutMeasurement &&
      previous.indices.size === posts.length &&
      posts.every((post, index) => previous.indices.get(post.id) === index &&
        (currentPosts.current[index] === post || feedContentKey(currentPosts.current[index]!) === feedContentKey(post)))
    )
      return previous;
    return new FeedGeometry(posts, layoutMeasurement, session.cards);
  }, [posts, layoutMeasurement, session.cards]);
  useLayoutEffect(() => {
    currentPosts.current = posts;
    previousMeasurement.current = layoutMeasurement;
  }, [posts, layoutMeasurement]);
  // The spacer reserves the full scroll height. The layout effect below mounts
  // the actual viewport and its buffer before paint, including on history restore.
  const [view, setView] = useState<number[]>([]);
  const viewRef = useRef(view);
  const range = useRef<{ first: number; last: number }>();
  const onDisclosureToggle = useCallback((region: HTMLElement, trigger?: HTMLElement) => {
    const row = region.closest<HTMLElement>("[data-feed-row]");
    if (!row) return;
    disclosure.current = {
      row, region, trigger,
      height: region.getBoundingClientRect().height,
      offset: (trigger ?? region).getBoundingClientRect().top - row.getBoundingClientRect().top,
    };
  }, []);
  const attach = useCallback(
    (id: string, node: HTMLDivElement | null, state: FeedCardState) => {
      const previous = rows.current.get(id);
      if (previous) observer.current?.unobserve(previous.firstElementChild!);
      if (node) {
        session.cards.set(id, state);
        rows.current.set(id, node);
        observer.current?.observe(node.firstElementChild!, { box: "border-box" });
      } else {
        rows.current.delete(id);
        if (disclosure.current?.row === previous) disclosure.current = undefined;
        if (
          !state.editor &&
          !state.commentsOpen &&
          !state.content &&
          !state.replying &&
          !state.tracks?.length &&
          !state.images?.read().length &&
          !state.expanded &&
          !state.slideUrl &&
          !state.revealed
        ) {
          session.cards.delete(id);
        }
      }
    },
    [session],
  );

  useLayoutEffect(() => {
    const list = root.current!;
    let frame = 0;
    let scrollTarget: EventTarget;
    let scroller = getPageScroller();
    if (!scroller) return;
    let bottomBeforeMount: number | undefined;
    let scroll = motion.current?.scroller === scroller ? motion.current
      : { scroller, position: scroller.scrollTop, direction: 0, time: -Infinity };
    motion.current = scroll;
    const galleryMedia = window.matchMedia("(max-width: 600px)");
    let resampleFrame = 0;
    const resample = new Set<Element>();
    const clearDisclosure = () => { disclosure.current = undefined; };
    const measureMotion = () => {
      const current = scroller!.scrollTop;
      if (current === scroll.position) return;
      clearDisclosure();
      scroll.direction = Math.sign(current - scroll.position);
      scroll.position = current;
      scroll.time = performance.now();
    };
    const movement = () => performance.now() - scroll.time < 200 ? scroll.direction : 0;
    const getViewport = () => {
      const listTop = list.getBoundingClientRect().top;
      const paneTop =
        scroller === document.scrollingElement ? 0 : scroller!.getBoundingClientRect().top;
      return { start: paneTop - listTop, size: scroller!.clientHeight, paneTop };
    };
    const readAnchor = (layout: FeedGeometry, { start, size, paneTop }: ReturnType<typeof getViewport>, moving: number, changing: (index: number) => boolean) => {
      if (start < 0 || !layout.ids.length) return -1;
      const tabs = list.parentElement?.querySelector(".feed-tabs") ?? document.querySelector(".feed-tabs");
      const dock = document.querySelector(".aero-bottom-dock, .bottom-nav")?.getBoundingClientRect();
      const top = start + Math.max(0, (tabs?.getBoundingClientRect().bottom ?? paneTop) - paneTop);
      const end = start + Math.min(size, dock?.height ? dock.top - paneTop : size);
      const first = layout.indexAt(top);
      const last = layout.indexAt(Math.max(top, end - 1));
      let candidate: number | undefined;
      for (let index = first; index <= last; index++) {
        // A partially clipped row can still be the only readable row, but
        // prioritize a stable header actually below the sticky tabs.
        if (changing(index) || !rows.current.has(layout.ids[index]!)) continue;
        if (candidate === undefined || moving < 0 || layout.offset(candidate) < top) candidate = index;
        if (moving >= 0 && layout.offset(index) >= top) break;
      }
      return candidate ?? first;
    };

    const findPins = () => {
      const selection = window.getSelection();
      const active = document.activeElement;
      const endpoints = selection?.isCollapsed ? [] : [selection?.anchorNode, selection?.focusNode];
      const pinned: number[] = [];
      for (const [id, row] of rows.current) {
        if (
          row.contains(active) ||
          row.contains(activeEmbed.current ?? null) ||
          endpoints.some((node) => node && row.contains(node)) ||
          row.querySelector("dialog[open], [data-feed-keep]")
        ) {
          const index = geometry.indices.get(id);
          if (index !== undefined) pinned.push(index);
        }
      }
      return pinned;
    };

    const update = (sync: boolean, extraIndex?: number) => {
      const posts = currentPosts.current;
      const viewport = getViewport();
      let start = viewport.start;
      const { size } = viewport;
      let adjustment = 0;

      let saved = pendingRestore.current;
      const previousLayout = previousGeometry.current;
      if (!saved && previousLayout && previousLayout !== geometry && start > 0) {
        const index = readAnchor(previousLayout, viewport, movement(), index => {
          const next = geometry.indices.get(previousLayout.ids[index]!);
          return next === undefined || previousLayout.height(index) !== geometry.height(next);
        });
        const id = previousLayout.ids[index];
        saved = id ? { id, index, offset: previousLayout.offset(index) - start } : lastAnchor.current;
      }
      previousGeometry.current = geometry;
      if (saved) {
        const index = geometry.indices.get(saved.id);
        const restoreIndex = pendingRestore.current
          ? (index ?? Math.min(saved.index, posts.length - 1))
          : index;
        if (restoreIndex !== undefined)
          adjustment = geometry.offset(restoreIndex) - saved.offset - start;
        pendingRestore.current = null;
      }
      start += adjustment;
      const overscan = overscanOverride === "1" ? 1 : overscanOverride === "2" ? 2
        : window.matchMedia("(max-width: 1100px)").matches ? 1 : 2;
      const first = geometry.indexAt(start - size * overscan);
      const last = geometry.indexAt(start + size * (1 + overscan));
      const current = viewRef.current;
      // Keep the existing range until the viewport approaches its buffered edge.
      const safeFirst = geometry.indexAt(start - size / 3);
      const safeLast = geometry.indexAt(start + size * 1.33);
      const previous = range.current;
      const buffered =
        previous &&
        !saved &&
        safeFirst >= previous.first &&
        safeLast <= previous.last &&
        previous.last < posts.length &&
        previous.last - previous.first <= last - first + 12;
      const startIndex = buffered ? previous.first : first;
      const endIndex = buffered ? previous.last : last;
      range.current = { first: startIndex, last: endIndex };
      // Focus can leave a playing iframe before the buffered range changes.
      const active = document.activeElement;
      if (active instanceof HTMLIFrameElement && list.contains(active))
        activeEmbed.current = active;
      if (!activeEmbed.current?.isConnected) activeEmbed.current = undefined;
      // Only scan for pinned controls when rows could actually be evicted.
      // Extra rows (selection, focus, dialog or media) must still be released.
      if (!buffered || extraIndex !== undefined || current.length !== endIndex - startIndex + 1) {
        const indices = new Set(
          Array.from({ length: endIndex - startIndex + 1 }, (_, i) => startIndex + i),
        );
        findPins().forEach((index) => indices.add(index));
        if (extraIndex !== undefined) indices.add(extraIndex);
        const next = [...indices].sort((a, b) => a - b);
        const rangeChanged =
          next.length !== current.length || next.some((index, i) => index !== current[i]);
        // Rows and spacers occupy the same geometry when they trade places.
        if (rangeChanged) {
          const scrollTop = scroller!.scrollTop;
          if (!saved && start > 0 && scroller!.scrollHeight - size - scrollTop < 2)
            bottomBeforeMount = scrollTop;
          viewRef.current = next;
          if (sync) flushSync(() => setView(next));
          else setView(next);
        }
      }
      if (Math.abs(adjustment) >= 0.5) {
        scroller!.scrollBy({ top: adjustment, behavior: "instant" });
        scroll.position = scroller!.scrollTop;
        start = getViewport().start;
      }
      const visible = geometry.indexAt(start);
      const nextAnchor =
        start > 0 && posts[visible]
          ? { id: posts[visible].id, index: visible, offset: geometry.offset(visible) - start }
          : null;
      lastAnchor.current = nextAnchor;
      remember(nextAnchor);
    };

    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          update(true);
        });
    };
    const onScroll = () => {
      measureMotion();
      schedule();
    };
    const reset = () => {
      clearDisclosure();
      pendingRestore.current = null;
      lastAnchor.current = null;
      scroll.position = scroller!.scrollTop;
      scroll.time = -Infinity;
      range.current = undefined;
      schedule();
    };
    let selecting = !window.getSelection()?.isCollapsed;
    const selectionChanged = () => {
      const selection = window.getSelection();
      const extended = Boolean(
        selection &&
        !selection.isCollapsed &&
        (list.contains(selection.anchorNode) || list.contains(selection.focusNode)),
      );
      if (selecting !== extended) {
        selecting = extended;
        schedule();
      }
    };
    const resize = () => {
      clearDisclosure();
      if (galleryMedia.matches !== measurement.mobileGallery) {
        measurement.mobileGallery = galleryMedia.matches;
        measurement.heights.clear();
        refreshLayoutMeasurement({ ...measurement });
      }
      const nextScroller = getPageScroller();
      if (nextScroller !== scroller && nextScroller) {
        scrollTarget.removeEventListener("scroll", onScroll);
        scroller = nextScroller;
        scroll = { scroller, position: scroller.scrollTop, direction: 0, time: -Infinity };
        motion.current = scroll;
        bindScroll();
      }
      schedule();
    };
    function bindScroll() {
      scrollTarget = scroller === document.scrollingElement ? window : scroller!;
      scrollTarget.addEventListener("scroll", onScroll, { passive: true });
    }
    const tab = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.defaultPrevented || !(event.target instanceof HTMLElement))
        return;
      const row = event.target.closest<HTMLElement>("[data-feed-row]");
      if (!row || row.querySelector("dialog[open]")) return;
      const controls = rowControls(row);
      if (event.target !== (event.shiftKey ? controls[0] : controls.at(-1))) return;
      const index = geometry.indices.get(row.dataset.feedRow ?? "");
      if (index === undefined) return;
      const next = index + (event.shiftKey ? -1 : 1);
      const adjacentPost = currentPosts.current[next];
      if (!adjacentPost || rows.current.has(adjacentPost.id)) return;
      update(true, next);
      const adjacent = rows.current.get(adjacentPost.id);
      if (!adjacent) return;
      const candidates = rowControls(adjacent);
      const control = event.shiftKey ? candidates.at(-1) : candidates[0];
      if (control) {
        event.preventDefault();
        control.focus();
        schedule();
      }
    };
    const sizes = new ResizeObserver((entries) => {
      const changed: { row: HTMLElement; index: number; height: number }[] = [];
      for (const entry of entries) {
        if (entry.target === list) {
          const nextWidth = entry.contentRect.width;
          if (nextWidth && nextWidth !== measurement.width) {
            if (measurement.width) measurement.heights.clear();
            measurement.width = nextWidth;
            refreshLayoutMeasurement({ ...measurement });
          }
        } else {
          const row = entry.target.parentElement!;
          const id = row.dataset.feedRow!;
          const index = geometry.indices.get(id);
          if (index === undefined || rows.current.get(id) !== row) continue;
          const height = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height + FEED_GAP;
          if (height <= FEED_GAP) continue;
          const state = session.cards.get(id);
          const key = feedHeightKey(currentPosts.current[index]!, state);
          const cached = measurement.heights.get(id);
          if (!measuredRows.current.has(row) && cached?.key === key && cached.height - height > 0.5) {
            // A remount can report a shorter inner row before the nested
            // observers finish. Keep the saved outer slot until layout settles.
            resample.add(entry.target);
            if (!resampleFrame) resampleFrame = requestAnimationFrame(() => {
              resampleFrame = 0;
              for (const target of resample) {
                if (!list.contains(target)) continue;
                measuredRows.current.add(target.parentElement!);
                sizes.unobserve(target);
                sizes.observe(target, { box: "border-box" });
              }
              resample.clear();
            });
            continue;
          }
          measuredRows.current.add(row);
          if (height !== geometry.height(index)) changed.push({ row, index, height });
          measurement.heights.delete(id);
          measurement.heights.set(id, { key, height });
          if (measurement.heights.size > 4096)
            measurement.heights.delete(measurement.heights.keys().next().value!);
        }
      }
      if (!changed.length) return;
      measureMotion();
      const moving = movement();
      const viewport = getViewport();
      const { start } = viewport;
      const changing = new Set(changed.map(({ index }) => index));
      let disclosureIndex: number | undefined;
      let disclosureOffset = 0;
      const activeDisclosure = disclosure.current;
      const disclosureRow = activeDisclosure && changed.find(({ row }) => row === activeDisclosure.row);
      if (activeDisclosure && disclosureRow && activeDisclosure.row.contains(activeDisclosure.region)) {
        const { row, region, trigger } = activeDisclosure;
        const height = region.getBoundingClientRect().height;
        const offset = (trigger ?? region).getBoundingClientRect().top - row.getBoundingClientRect().top;
        // Opening a disclosure changes the row below this boundary. Preserve
        // the reader here through the comment animation and delayed response.
        if (height !== activeDisclosure.height) {
          disclosureIndex = disclosureRow.index;
          disclosureOffset = offset - activeDisclosure.offset;
          if (!trigger || height === 0) clearDisclosure();
        }
        activeDisclosure.height = height;
        activeDisclosure.offset = offset;
      }
      // Keep the same post anchored as the preview grows, the form clears
      // and the saved comment arrives. The draft is already gone by then.
      if (disclosureIndex === undefined && start > 0) {
        disclosureIndex = changed.find(({ row }) => {
          const discussion = row.querySelector(".comments-disclosure.is-open");
          if (!discussion) return false;
          const rect = discussion.getBoundingClientRect();
          return rect.bottom > viewport.paneTop && rect.top < viewport.paneTop + viewport.size;
        })?.index;
      }
      const anchor = disclosureIndex ?? readAnchor(geometry, viewport, moving, index => changing.has(index));
      const scrollTop = scroller!.scrollTop;
      const atBottom = disclosureIndex === undefined && start > 0 && moving >= 0 && (
        scroller!.scrollHeight - scroller!.clientHeight - scrollTop < 2 ||
        (bottomBeforeMount !== undefined && Math.abs(scrollTop - bottomBeforeMount) < 2)
      );
      bottomBeforeMount = undefined;
      let adjustment = disclosureOffset;
      let totalDelta = 0;
      for (const { row, index, height } of changed) {
        row.style.height = `${height}px`;
        const delta = geometry.measure(index, height);
        if (index < anchor) adjustment += delta;
        totalDelta += delta;
      }
      // Publish geometry and preserve the anchor in the same rendering step.
      // ResizeObserver measures the inner card, so writing the outer row cannot
      // trigger another measurement of the same height.
      if (atBottom && Math.abs(totalDelta) >= 0.5)
        scroller!.scrollTo({ top: scroller!.scrollHeight, behavior: "instant" });
      else if (Math.abs(adjustment) >= 0.5)
        scroller!.scrollTo({ top: scrollTop + adjustment, behavior: "instant" });
      scroll.position = scroller!.scrollTop;
      schedule();
    });
    observer.current = sizes;
    measurement.mobileGallery ??= galleryMedia.matches;
    sizes.observe(list);
    for (const row of rows.current.values()) sizes.observe(row.firstElementChild!, { box: "border-box" });
    bindScroll();
    window.addEventListener("resize", resize);
    window.addEventListener("blur", schedule);
    window.addEventListener(FEED_SCROLL_RESET, reset);
    window.visualViewport?.addEventListener("resize", schedule);
    list.addEventListener("keydown", tab);
    list.addEventListener("keydown", clearDisclosure, true);
    list.addEventListener("pointerdown", clearDisclosure, true);
    list.addEventListener("focusout", schedule);
    list.addEventListener("click", schedule);
    document.addEventListener("selectionchange", selectionChanged);
    const fontChange = () => {
      // Resetting estimates can shorten the spacer and clamp scrollTop before
      // the next layout effect. Keep the anchor from the measured layout.
      pendingRestore.current ??= lastAnchor.current;
      measurement.heights.clear();
      refreshLayoutMeasurement({ ...measurement });
    };
    document.fonts.addEventListener("loadingdone", fontChange);
    update(false);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(resampleFrame);
      sizes.disconnect();
      observer.current = undefined;
      scrollTarget.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", resize);
      window.removeEventListener("blur", schedule);
      window.removeEventListener(FEED_SCROLL_RESET, reset);
      window.visualViewport?.removeEventListener("resize", schedule);
      list.removeEventListener("keydown", tab);
      list.removeEventListener("keydown", clearDisclosure, true);
      list.removeEventListener("pointerdown", clearDisclosure, true);
      list.removeEventListener("focusout", schedule);
      list.removeEventListener("click", schedule);
      document.removeEventListener("selectionchange", selectionChanged);
      document.fonts.removeEventListener("loadingdone", fontChange);
    };
  }, [geometry, measurement, remember, session.cards]);

  useLayoutEffect(() => {
    for (const id of measurement.heights.keys()) {
      if (!geometry.indices.has(id)) measurement.heights.delete(id);
    }
  }, [geometry, measurement]);

  const visibleIndices = view.filter((index) => index < posts.length);
  let cursor = 0;
  return (
    <div className="feed-window" style={{ "--feed-gap": `${FEED_GAP}px` } as CSSProperties} ref={root} data-feed-count={posts.length}>
      {visibleIndices.flatMap((index) => {
        const post = posts[index]!;
        const space = geometry.offset(index) - geometry.offset(cursor);
        cursor = index + 1;
        return [
          space > 0 && (
            <div key={`before-${post.id}`} aria-hidden="true" style={{ height: space }} />
          ),
          <Row key={post.id} post={post} height={geometry.height(index)}
            session={session} pinTarget={pinTarget} attach={attach} onDisclosureToggle={onDisclosureToggle} />,
        ];
      })}
      {cursor < posts.length && (
        <div
          aria-hidden="true"
          style={{ height: geometry.offset(posts.length) - geometry.offset(cursor) }}
        />
      )}
    </div>
  );
}
