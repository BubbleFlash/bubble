import { Navigate, Route, Routes, matchPath, useLocation, useNavigationType } from "react-router-dom";
import { createFeedSession, FeedSessionContext } from "./lib/feedWindow";
import { Suspense, lazy, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { NotificationDTO } from "@commune/shared";
import { useAuth } from "./store/auth";
import { useMusicPlayer } from "./store/music";
import AeroTitlebar from "./components/AeroTitlebar";
import Header, { AUTH_PATHS } from "./components/Header";
import FeedPage, { type FeedVisit } from "./pages/FeedPage";
import VerifyBanner from "./components/VerifyBanner";
import PwaBanner from "./components/PwaBanner";
import LeftNav from "./components/LeftNav";
import RightRail from "./components/RightRail";
import BottomNav from "./components/BottomNav";
import { PageSkeleton } from "./components/Skeleton";
import ErrorBoundary from "./components/ErrorBoundary";
import { useNotificationReadSession, useProfile } from "./hooks/useSocial";
import { useStoredFont } from "./lib/siteFont";
import { appearanceStyle } from "./lib/appearance";
import { reportError } from "./lib/report";
import { prefetchLikelyRoutes } from "./lib/prefetch";
import MusicPlayer from "./components/MusicPlayer";
import BackToTop from "./components/BackToTop";
import Snowfall from "./components/Snowfall";
import GameCatalogDialog from "./components/GameCatalogDialog";
import { useStickyTabs } from "./hooks/useStickyTabs";
import { scrollToTop } from "./lib/scrollToTop";

function DesktopHoverCards({ viewerId }: { viewerId: string }) {
  const [Cards, setCards] = useState<typeof import("./components/SocialHoverCard").default>();
  useEffect(() => {
    const pointer = window.matchMedia("(min-width: 768px) and (hover: hover) and (pointer: fine)");
    let active = true;
    const sync = () => {
      if (!pointer.matches) {
        setCards(undefined);
        return;
      }
      // An offline miss for this optional chunk must not replace the feed.
      void import("./components/SocialHoverCard").then(module => {
        if (active && pointer.matches) setCards(() => module.default);
      }).catch(error => reportError("promise", error));
    };
    sync();
    pointer.addEventListener("change", sync);
    return () => {
      active = false;
      pointer.removeEventListener("change", sync);
    };
  }, []);
  return Cards ? <Cards viewerId={viewerId} /> : null;
}

const SettingsPage = lazy(() => import("./pages/SettingsPage"));
const PostPage = lazy(() => import("./pages/PostPage"));
const SiteInfoPage = lazy(() => import("./pages/SiteInfoPage"));
const ProfilePage = lazy(() => import("./pages/ProfilePage"));
const FriendsPage = lazy(() => import("./pages/FriendsPage"));
const NotificationsPage = lazy(() => import("./pages/NotificationsPage"));
import { inStaffArea } from "./lib/navigation";
import ModerationNotices from "./components/ModerationNotices";

const ModerationPage = lazy(() => import("./pages/ModerationPage"));
const AdminPage = lazy(() => import("./pages/AdminPage"));
const SearchPage = lazy(() => import("./pages/SearchPage"));
const CommunitiesPage = lazy(() => import("./pages/CommunitiesPage"));
const CommunityPage = lazy(() => import("./pages/CommunityPage"));
const PlusPage = lazy(() => import("./pages/PlusPage"));
const InsightsPage = lazy(() => import("./pages/InsightsPage"));
const MessagesPage = lazy(() => import("./pages/MessagesPage"));
const NewsPage = lazy(() => import("./pages/NewsPage"));
const ContactPage = lazy(() => import("./pages/ContactPage"));
const MusicPage = lazy(() => import("./pages/MusicPage"));
const UserMusicPage = lazy(() => import("./pages/UserMusicPage"));

const TITLES: Record<string, string> = {
  "/": "Bubble — открытая платформа групп",
  "/explore": "Обзор",
  "/about": "О проекте",
  "/rules": "Правила сообщества",
  "/news": "Последние новости",
  "/contact": "Связаться",
  "/plus": "Bubble Plus",
  "/insights": "Статистика",
  "/messages": "Сообщения",
  "/communities": "Группы",
  "/notifications": "Уведомления",
  "/search": "Поиск",
  "/friends": "Друзья",
  "/settings": "Настройки",
  "/login": "Вход",
  "/register": "Регистрация",
  "/forgot-password": "Восстановление пароля",
  "/reset-password": "Сброс пароля",
  "/confirm-email-change": "Смена почты",
  "/admin": "Администрирование",
  "/moderation": "Модерация",
  "/admin/errors": "Мониторинг",
  "/music": "Музыка",
};

/** Per-page browser title and canonical link, so tabs, history and search engines get real names. */
function RouteMeta() {
  const { pathname } = useLocation();
  useEffect(() => {
    const user = /^\/u\/([^/]+)/.exec(pathname)?.[1];
    const community = /^\/c\/([^/]+)/.exec(pathname)?.[1];
    const name =
      TITLES[pathname] ??
      (user
        ? "Профиль"
        : community
          ? `c/${decodeURIComponent(community)}`
          : pathname.startsWith("/messages")
            ? "Сообщения"
            : pathname.startsWith("/posts/")
              ? "Запись"
              : "Bubble");
    if (!user) document.title = pathname === "/" ? name : `${name} · Bubble`;

    let link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "canonical";
      document.head.appendChild(link);
    }
    link.href = `${window.location.origin}${pathname}`;

    // Let routes with an input that already received initial focus keep it.
    const main = document.getElementById("main");
    const focused = document.activeElement;
    if (!focused?.hasAttribute("data-route-focus") || !main?.contains(focused)) {
      main?.focus({ preventScroll: true });
    }
  }, [pathname]);
  return null;
}

function Protected({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <PageSkeleton />;
  return user ? <>{children}</> : <Navigate to="/login" replace />;
}

/** "/" shows the feed to members and the public Explore page to everyone else. */
function Home({ feedVisits }: { feedVisits?: Map<string, FeedVisit> }) {
  const { user, loading } = useAuth();
  const { key } = useLocation();
  if (loading) return <PageSkeleton />;
  return user ? <FeedPage key={`${user.id}/${key}`} visits={feedVisits} /> : <SiteInfoPage />;
}

function AppRoutes({ onNotificationItems, onWallpaperPreview, onOpacityPreview }: {
  onNotificationItems: (items: NotificationDTO[]) => void;
  onWallpaperPreview?: (path?: string | null) => void;
  onOpacityPreview?: (value?: number) => void;
}) {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const userId = user?.id;
  // The unwindowed comparison build needs the regular DOM scroll positions.
  const feedVisits = useMemo(() => userId && import.meta.env.VITE_FEED_WINDOW === "0" ? new Map<string, FeedVisit>() : undefined, [userId]);
  const feedSession = useContext(FeedSessionContext);
  const feedHistory = feedVisits ?? feedSession?.history;
  const { track } = useMusicPlayer();
  return (
    <ErrorBoundary routeKey={pathname} preservePlayback={Boolean(track)}>
      <Suspense fallback={<PageSkeleton />}>
      <Routes>
        <Route path="/login" element={<SiteInfoPage />} />
        <Route path="/register" element={<SiteInfoPage />} />
        <Route path="/explore" element={<SiteInfoPage />} />
        <Route path="/about" element={<SiteInfoPage />} />
        <Route path="/rules" element={<SiteInfoPage />} />
        <Route path="/forgot-password" element={<SiteInfoPage />} />
        <Route path="/reset-password" element={<SiteInfoPage />} />
        <Route path="/verify-email" element={<SiteInfoPage />} />
        <Route path="/confirm-email-change" element={<SiteInfoPage />} />
        <Route path="/" element={<Home feedVisits={feedVisits} />} />
        <Route
          path="/posts/:id"
          element={<PostPage feedReturnKey={Array.from(feedHistory?.keys() ?? []).at(-1)} />}
        />
        <Route
          path="/u/:username/music"
          element={<Protected><UserMusicPage /></Protected>}
        />
        <Route
          path="/u/:username"
          element={
            <Protected>
              <ProfilePage key={`${userId}:${pathname.toLowerCase()}`} />
            </Protected>
          }
        />
        <Route path="/settings" element={<Protected><SettingsPage onWallpaperPreview={onWallpaperPreview} onOpacityPreview={onOpacityPreview} /></Protected>} />
        <Route path="/friends" element={<Protected><FriendsPage /></Protected>} />
        <Route path="/friends/:username" element={<Protected><FriendsPage /></Protected>} />
        <Route
          path="/notifications"
          element={
            <Protected>
              <NotificationsPage onItems={onNotificationItems} />
            </Protected>
          }
        />
        <Route
          path="/admin"
          element={
            <Protected>
              <Navigate to="/moderation" replace />
            </Protected>
          }
        />
        <Route path="/moderation" element={<Protected><ModerationPage /></Protected>} />
        <Route path="/admin/errors" element={<Protected><AdminPage /></Protected>} />

        <Route
          path="/communities"
          element={
            <Protected>
              <CommunitiesPage />
            </Protected>
          }
        />
        <Route
          path="/c/:slug"
          element={
            <Protected>
              <CommunityPage />
            </Protected>
          }
        />
        <Route
          path="/search"
          element={
            <Protected>
              <SearchPage />
            </Protected>
          }
        />
        <Route
          path="/music"
          element={
            <Protected>
              <MusicPage />
            </Protected>
          }
        />
        <Route
          path="/plus"
          element={
            <Protected>
              <PlusPage />
            </Protected>
          }
        />
        <Route
          path="/insights"
          element={
            <Protected>
              <InsightsPage />
            </Protected>
          }
        />
        <Route path="/news" element={<NewsPage />} />
        <Route path="/contact" element={<ContactPage />} />
        <Route
          path="/messages"
          element={
            <Protected>
              <MessagesPage />
            </Protected>
          }
        />
        <Route
          path="/messages/:id"
          element={
            <Protected>
              <MessagesPage />
            </Protected>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}

export default function App() {
  useStickyTabs();
  const location = useLocation();
  const { pathname } = location;
  const navigationType = useNavigationType();
  const previousLocation = useRef(location);
  useLayoutEffect(() => {
    const previous = previousLocation.current;
    previousLocation.current = location;
    const { pathname, hash, search, state } = location;
    if (previous === location || navigationType === "POP" || hash || state?.restoreCommunityScroll) return;
    if (pathname === "/" && typeof state?.feedHistoryKey === "string") return;
    if (matchPath("/posts/:id", pathname)) {
      if (new URLSearchParams(search).get("comment")) return;
    } else if (pathname === previous.pathname && search !== previous.search) {
      return;
    }
    scrollToTop();
  }, [location, navigationType]);
  const { user } = useAuth();
  const feedSession = useMemo(createFeedSession, [user?.id]);
  const currentFeedSession = useRef(feedSession);
  const feedSessionMounted = useRef(false);
  useEffect(() => {
    currentFeedSession.current = feedSession;
    feedSessionMounted.current = true;
    return () => {
      feedSessionMounted.current = false;
      // Development StrictMode immediately re-runs this effect for the same session.
      queueMicrotask(() => {
        if (!feedSessionMounted.current || currentFeedSession.current !== feedSession) feedSession.dispose();
      });
    };
  }, [feedSession]);
  const onNotificationsPage = Boolean(matchPath("/notifications", pathname));
  const openedNotification = navigationType !== "POP" && location.state?.fromNotification === true;
  const notificationVisit = useRef<string>();
  const { remember, finish } = useNotificationReadSession();
  const userId = user?.id;
  useLayoutEffect(() => {
    const previousUser = notificationVisit.current;
    if (previousUser && previousUser !== userId) finish([]);
    else if (previousUser && !onNotificationsPage) finish(openedNotification ? [] : undefined);
    notificationVisit.current = onNotificationsPage ? userId : undefined;
  }, [onNotificationsPage, openedNotification, userId, finish]);
  useEffect(() => {
    if (!onNotificationsPage || !userId) return;
    const leave = () => finish();
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [onNotificationsPage, userId, finish]);
  const projectLanding = ["/about", "/rules", "/explore", "/verify-email", ...AUTH_PATHS].includes(pathname) || (!user && pathname === "/");
  const signedIn = Boolean(user);
  const containedScroll = signedIn && !projectLanding && /\bAndroid\b.*\bFirefox\//.test(navigator.userAgent);
  const [wallpaperPreview, setWallpaperPreview] = useState<string | null>();
  const [opacityPreview, setOpacityPreview] = useState<number>();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [gamesTrigger, setGamesTrigger] = useState<HTMLButtonElement | null>(null);
  const homeRef = useRef<HTMLDivElement>(null);
  const chromeRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const profileName = matchPath("/u/:username", pathname)?.params.username;
  const visitingProfile = Boolean(user && profileName && profileName.toLowerCase() !== user.username.toLowerCase());
  const { data: profile, isError: profileError } = useProfile(profileName ?? "", visitingProfile);
  const profileTheme = visitingProfile && !profileError ? profile?.profileAppearance : undefined;
  const appearance = profileTheme ?? user?.appearance;
  const fontFamily = useStoredFont(user?.hideProfileFonts ? user.appearance?.font : appearance?.font);
  const preview = pathname === "/settings" ? wallpaperPreview : undefined;
  const localWallpaper = preview?.startsWith("blob:") ? preview : undefined;
  const backgroundUrl = preview === undefined ? appearance?.backgroundUrl : preview;
  useLayoutEffect(() => {
    const root = document.documentElement;
    const update = () => root.toggleAttribute("data-aero-no-scroll", root.scrollHeight <= root.clientHeight);
    const observer = new ResizeObserver(update);
    observer.observe(document.body);
    if (homeRef.current) observer.observe(homeRef.current);
    window.addEventListener("resize", update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
      root.removeAttribute("data-aero-no-scroll");
    };
  }, [projectLanding]);
  // Once signed in, quietly download the most-used pages so tapping them is instant.
  useEffect(() => {
    if (signedIn) prefetchLikelyRoutes();
  }, [signedIn]);

  const primaryColor = appearance?.primaryColor;
  useLayoutEffect(() => {
    if (!primaryColor) return;
    const root = document.documentElement;
    root.style.setProperty("--aero-chosen-primary", primaryColor);
    return () => {
      root.style.removeProperty("--aero-chosen-primary");
    };
  }, [projectLanding, primaryColor]);

  useLayoutEffect(() => {
    const home = homeRef.current;
    const chrome = chromeRef.current;
    if (!home || !chrome) return;
    const update = () => {
      home.style.setProperty("--aero-chrome-height", `${chrome.getBoundingClientRect().height}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(chrome);
    return () => observer.disconnect();
  }, [projectLanding]);
  useLayoutEffect(() => {
    // Firefox keeps the stationary header mask at all zoom levels.
    if (CSS.supports("-moz-appearance", "none")) return;
    const home = homeRef.current;
    const chrome = chromeRef.current;
    const content = home?.querySelector<HTMLElement>(".aero-window > .shell");
    if (!home || !chrome || !content) return;
    const viewport = window.visualViewport;
    const narrow = window.matchMedia("(max-width: 1100px)");
    let frame = 0;
    const update = () => {
      frame = 0;
      const overlap = chrome.getBoundingClientRect().bottom - content.getBoundingClientRect().top;
      content.style.clipPath = overlap > 0 ? `inset(${Math.ceil(overlap)}px -100vmax -100vmax -100vmax)` : "";
    };
    const schedule = () => { if (narrow.matches && !frame) frame = requestAnimationFrame(update); };
    const observer = new ResizeObserver(schedule);
    const stop = () => {
      observer.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      content.style.removeProperty("clip-path");
    };
    const sync = () => {
      stop();
      // Only pinch zoom on narrow screens needs the moving clip. A fixed
      // wallpaper strip can cover the content when the visual viewport moves.
      const movingClip = narrow.matches && (!viewport || viewport.scale > 1);
      home.toggleAttribute("data-zoom-clip", movingClip);
      if (!movingClip) return;
      observer.observe(chrome);
      observer.observe(content);
      window.addEventListener("scroll", schedule, { passive: true });
      window.addEventListener("resize", schedule);
      update();
    };
    sync();
    const zoomChanged = () => {
      if (viewport && narrow.matches && (viewport.scale > 1) !== home.hasAttribute("data-zoom-clip")) sync();
    };
    narrow.addEventListener("change", sync);
    viewport?.addEventListener("resize", zoomChanged);
    return () => {
      home.removeAttribute("data-zoom-clip");
      viewport?.removeEventListener("resize", zoomChanged);
      narrow.removeEventListener("change", sync);
      stop();
    };
  }, [projectLanding, pathname]);
  useLayoutEffect(() => {
    const home = homeRef.current;
    const dock = dockRef.current;
    const nav = navRef.current;
    if (!home || !dock || !nav) return;
    const update = () => {
      home.style.setProperty("--aero-bottom-nav-height", `${nav.getBoundingClientRect().height}px`);
      const dockHeight = dock.getBoundingClientRect().height;
      if (dockHeight) home.style.setProperty("--aero-bottom-dock-height", `${dockHeight}px`);
      else home.style.removeProperty("--aero-bottom-dock-height");
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(dock);
    observer.observe(nav);
    return () => {
      observer.disconnect();
      home.style.removeProperty("--aero-bottom-nav-height");
      home.style.removeProperty("--aero-bottom-dock-height");
    };
  }, [projectLanding, signedIn]);
  useLayoutEffect(() => {
    const home = homeRef.current;
    if (!home || !containedScroll) return;
    const firefoxWindow = window as Window & { mozInnerScreenY?: number };
    const update = () => {
      const top = firefoxWindow.mozInnerScreenY;
      if (top === undefined) return;
      const outsideViewport = Math.max(0, Math.ceil(window.screen.height - top - window.innerHeight));
      home.style.setProperty("--aero-android-bottom-gap", `${outsideViewport}px`);
    };
    update();
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("resize", update);
      home.style.removeProperty("--aero-android-bottom-gap");
    };
  }, [containedScroll]);
  // Messages need room for two panes, so that page drops the news column.
  const wide = pathname.startsWith("/messages") || inStaffArea(user?.role, pathname);
  const guestLanding = projectLanding;

  const skip = (
    <a href="#main" className="skip-link">
      Skip to content
    </a>
  );

  return (
    <div
      className="aero-app aero-home"
      ref={homeRef}
      data-theme="aero-blue"
      data-aero-contained-scroll={containedScroll || undefined}
      data-custom-font={Boolean(fontFamily) || undefined}
      data-custom-primary={Boolean(appearance?.primaryColor) || undefined}
      data-custom-wallpaper={Boolean(backgroundUrl) || undefined}
      data-custom-opacity={(pathname === "/settings" && opacityPreview !== undefined) || user?.appearance?.windowOpacity !== undefined || undefined}
      style={appearanceStyle({ ...appearance, backgroundUrl, windowOpacity: pathname === "/settings" ? opacityPreview ?? user?.appearance?.windowOpacity : user?.appearance?.windowOpacity }, fontFamily, localWallpaper)}
    >
      <Snowfall />
      <div className="aero-fixed-frame" aria-hidden="true" />
      <div className="aero-window" data-bottom-nav={signedIn && !projectLanding || undefined}>
        {skip}
        <RouteMeta />
        <div className="aero-window-chrome" ref={chromeRef}>
          <AeroTitlebar />
          <Header
            menuOpen={mobileMenuOpen}
            setMenuOpen={setMobileMenuOpen}
            onOpenGames={setGamesTrigger}
            minimal={projectLanding}
          />
          {!projectLanding && <VerifyBanner />}
        </div>
        <PwaBanner />
        <div className={`shell${user && !projectLanding ? " has-left" : ""}${wide ? " wide" : ""}${guestLanding ? " guest-landing-shell" : ""}`}>
          {user && !projectLanding && <LeftNav onOpenGames={setGamesTrigger} />}
          <main id="main" tabIndex={-1} className="container">
            {user && !projectLanding && <ModerationNotices key={user.id} />}
            <FeedSessionContext.Provider value={feedSession}>
              <AppRoutes onWallpaperPreview={setWallpaperPreview} onOpacityPreview={setOpacityPreview} onNotificationItems={remember} />
            </FeedSessionContext.Provider>
          </main>
          {!wide && !guestLanding && <RightRail />}
        </div>
        {!wide && <BackToTop route={pathname} />}
        {!projectLanding && <div className="aero-bottom-dock" ref={dockRef}>
          <MusicPlayer />
          <BottomNav navRef={navRef} menuOpen={mobileMenuOpen} onToggleMenu={() => setMobileMenuOpen((open) => !open)} />
        </div>}
      </div>
      {user && !projectLanding && <DesktopHoverCards key={user.id + location.key} viewerId={user.id} />}
      {gamesTrigger && <GameCatalogDialog onClose={() => {
        setGamesTrigger(null);
        gamesTrigger.focus();
      }} />}
    </div>
  );
}
