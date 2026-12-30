import { useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { ProfileAvatarPresence } from "../components/Avatar";
import Composer from "../components/Composer";
import PostList from "../components/PostList";
import { useFeed } from "../hooks/usePosts";
import type { FeedType } from "../hooks/usePosts";
import { useQueryClient } from "@tanstack/react-query";
import { getPageScroller, scrollToTop } from "../lib/scrollToTop";
import { refreshFeed } from "../lib/feedNavigation";
import { FeedSessionContext, type FeedAnchor } from "../lib/feedWindow";

const TABS: Array<{ id: FeedType; label: string; empty: string }> = [
  {
    id: "following",
    label: "Подписки",
    empty: "Здесь пока пусто. Подпишитесь на пользователей в их профилях.",
  },
  { id: "all", label: "Все записи", empty: "Записей пока нет. Напишите первую!" },
];

export interface FeedVisit {
  tab: FeedType;
  pageTop: number;
  mainTop: number;
  anchor?: { postId: string; top: number };
}

export default function FeedPage({ visits }: { visits?: Map<string, FeedVisit> }) {
  const session = useContext(FeedSessionContext);
  const location = useLocation();
  const { key } = location;
  const navigationType = useNavigationType();
  const returnKey = typeof location.state?.feedHistoryKey === "string" ? location.state.feedHistoryKey : undefined;
  const [returnVisit] = useState(() => returnKey ? visits?.get(returnKey) : undefined);
  const [back] = useState(() => {
    const source = navigationType === "POP" ? key : returnKey;
    return source ? session?.history.get(source) : undefined;
  });
  const [tab, setTab] = useState<FeedType>(() =>
    back?.tab ?? (navigationType === "POP" ? visits?.get(key)?.tab : undefined) ?? returnVisit?.tab ?? "following");
  const [restore, setRestore] = useState(back?.anchor ?? null);
  const [revision, setRevision] = useState(0);
  const remember = useCallback((anchor: FeedAnchor | null) => session?.remember(key, tab, anchor), [session, key, tab]);
  const feed = useFeed(tab);
  const queryClient = useQueryClient();
  const active = TABS.find((t) => t.id === tab)!;
  const hasPosts = Boolean(feed.data);
  const switchingTab = useRef(false);

  useLayoutEffect(() => {
    // The full-list build has no FeedWindow to handle history.
    if (!visits || !hasPosts) return;
    const main = document.getElementById("main");
    let scroller = getPageScroller();
    let restoredCard: Element | undefined;
    const updateScroller = () => { scroller = getPageScroller(); };
    const findCard = (postId: string) => main?.querySelector(`article.feed-post[data-post-id="${CSS.escape(postId)}"]`);
    const savePosition = (anchor?: FeedVisit["anchor"]) => {
      const pageTop = scroller?.scrollTop ?? 0;
      const mainTop = main?.scrollTop ?? 0;
      const previous = visits.get(key);
      if (!anchor && previous?.tab === tab && previous.pageTop === pageTop && previous.mainTop === mainTop) return;
      // Keep the most recently viewed entry last for the post's return link.
      visits.delete(key);
      visits.set(key, { tab, pageTop, mainTop, anchor });
      if (visits.size > 50) visits.delete(visits.keys().next().value!);
    };
    const saveOnScroll = (event: Event) => {
      if (event.target !== document && event.target !== scroller && event.target !== main) return;
      const postId = restoredCard?.getAttribute("data-post-id");
      const bounds = postId && restoredCard?.getBoundingClientRect();
      if (postId && bounds && bounds.bottom > 0 && bounds.top < window.innerHeight) {
        savePosition({ postId, top: bounds.top });
      } else {
        restoredCard = undefined;
        savePosition();
      }
    };
    const capturePosition = () => {
      if (!main || (!scroller?.scrollTop && !main.scrollTop)) {
        savePosition();
        return;
      }
      const top = document.querySelector(".aero-window-chrome")?.getBoundingClientRect().bottom ?? 0;
      const cards = main.getElementsByClassName("feed-post");
      // Cards are stacked in DOM order. Locate the first visible one without
      // reading the layout of every preceding card in a long feed.
      let first = 0;
      let end = cards.length;
      while (first < end) {
        const middle = Math.floor((first + end) / 2);
        if (cards[middle]!.getBoundingClientRect().bottom <= top) first = middle + 1;
        else end = middle;
      }
      const card = cards[first];
      const postId = card?.getAttribute("data-post-id");
      const cardTop = card?.getBoundingClientRect().top ?? window.innerHeight;
      savePosition(postId && cardTop < window.innerHeight ? { postId, top: cardTop } : undefined);
    };
    const saveBeforeLink = (event: MouseEvent) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (link?.origin === window.location.origin && link.pathname !== location.pathname) capturePosition();
    };
    const stopTracking = () => {
      window.removeEventListener("scroll", saveOnScroll, true);
      window.removeEventListener("click", saveBeforeLink, true);
    };
    const trackPosition = (anchor?: FeedVisit["anchor"]) => {
      savePosition(anchor);
      window.addEventListener("scroll", saveOnScroll, { capture: true, passive: true });
      window.addEventListener("click", saveBeforeLink, true);
      window.addEventListener("popstate", stopTracking, { capture: true, once: true });
    };
    window.addEventListener("resize", updateScroller);

    let frame: number | undefined;
    const savedVisit = switchingTab.current ? undefined : visits.get(location.key) ?? returnVisit;
    switchingTab.current = false;
    if (savedVisit && savedVisit.tab === tab) {
      // The browser can restore its document scroll after the history navigation event.
      frame = requestAnimationFrame(() => {
        const restoreScroller = scroller;
        restoreScroller?.scrollTo({ top: savedVisit.pageTop, behavior: "instant" });
        main?.scrollTo({ top: savedVisit.mainTop, behavior: "instant" });
        const anchor = savedVisit.anchor;
        const card = anchor && findCard(anchor.postId);
        if (!anchor || !card || !restoreScroller) {
          trackPosition();
          return;
        }

        const alignCard = () => restoreScroller.scrollBy({ top: card.getBoundingClientRect().top - anchor.top, behavior: "instant" });
        alignCard();
        // Offscreen cards can switch from estimated to measured heights after scrolling.
        frame = requestAnimationFrame(() => {
          alignCard();
          restoredCard = card;
          trackPosition(anchor);
        });
      });
    } else {
      trackPosition();
    }

    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      window.removeEventListener("resize", updateScroller);
      window.removeEventListener("popstate", stopTracking, true);
      stopTracking();
    };
  }, [hasPosts, key, location, returnVisit, tab, visits]);

  return (
    <>
      <Composer />
      <div className="tabs feed-tabs" role="tablist" aria-label="Лента">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={t.id === tab}
            className={`tab ${t.id === tab ? "active" : ""}`}
            onClick={() => {
              if (t.id !== tab) switchingTab.current = true;
              scrollToTop();
              setRestore(null);
              setRevision(previous => previous + 1);
              visits?.set(key, { tab: t.id, pageTop: 0, mainTop: 0 });
              refreshFeed(queryClient, t.id);
              setTab(t.id);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <ProfileAvatarPresence.Provider value={false}>
        <PostList inlineComments query={feed} emptyMessage={active.empty}
          windowing={session && import.meta.env.VITE_FEED_WINDOW !== "0" ? {
            key: `${tab}:${revision}`, session, measurement: session.measurements[tab], remember, restore,
          } : undefined} />
      </ProfileAvatarPresence.Provider>
    </>
  );
}
