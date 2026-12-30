import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { displayNameOf, type ProfileBadge, type SocialPreviewDTO } from "@commune/shared";
import { useToggleFollow } from "../hooks/useSocial";
import { api } from "../lib/api";
import Avatar from "./Avatar";
import ProfileAction from "./ProfileAction";
import { useMembership } from "../hooks/useCommunities";
import AssetImage from "./AssetImage";
import BadgeIcon from "./BadgeIcon";
import ProfileStatus from "./ProfileStatus";
import { NowPlaying } from "./NowPlaying";
import "../styles/profile.css";
import "../styles/social-hover.css";

type Target = { anchor: HTMLAnchorElement; path: string; group: boolean };

function targetOf(node: EventTarget | null): Target | undefined {
  if (!(node instanceof Element) || node.closest("dialog, .social-hover, .badge-tooltip-anchor")) return;
  const anchor = node.closest<HTMLAnchorElement>("a[href]");
  if (!anchor || !anchor.closest("#main, .notification-menu, .right-rail") || anchor.origin !== location.origin) return;
  const match = /^\/(u|c)\/([a-z0-9_-]+)\/?$/i.exec(anchor.pathname);
  if (!match) return;
  const group = match[1] === "c";
  return { anchor, group, path: (group ? "/communities/" : "/users/") + match[2] + "/preview" };
}

function FriendActions({ person, refresh, refreshing }: { person: SocialPreviewDTO; refresh: () => void; refreshing: boolean }) {
  const follow = useToggleFollow(person.handle);
  const state = person.relationship;
  const [confirming, setConfirming] = useState(false);
  const busy = follow.isPending || refreshing;
  if (state === "friends" && confirming) {
    return <div className="social-hover-actions" role="group" aria-label="Удалить из друзей?">
      <span>Удалить из друзей?</span>
      <ProfileAction icon="check" label="Удалить" disabled={busy}
        onClick={() => follow.mutate(false, { onSuccess: refresh, onSettled: () => setConfirming(false) })} />
      <ProfileAction icon="close" label="Отмена" disabled={busy} onClick={() => setConfirming(false)} />
    </div>;
  }
  return <div className="social-hover-actions">
    <ProfileAction icon="mail" label="Написать сообщение" to={"/messages?to=" + encodeURIComponent(person.handle)} />
    {state === "sent" ? <ProfileAction icon="check" label="Заявка отправлена" disabled /> :
      state === "friends" ? <ProfileAction icon="person_remove" label="Удалить из друзей" disabled={busy} onClick={() => setConfirming(true)} /> :
      <ProfileAction icon={state === "incoming" ? "how_to_reg" : "person_add"}
        label={state === "incoming" ? "Добавить в ответ" : "Добавить в друзья"} disabled={busy}
        onClick={() => follow.mutate(true, { onSuccess: refresh })} />}
    {follow.error && <div role="alert" className="error">{follow.error.message}</div>}
  </div>;
}

function GroupAction({ group, refresh, refreshing }: { group: SocialPreviewDTO; refresh: () => void; refreshing: boolean }) {
  const { join, leave } = useMembership(group.handle);
  const [confirming, setConfirming] = useState(false);
  const busy = join.isPending || leave.isPending || refreshing;
  if (group.joinedByMe === undefined || (group.joinedByMe && !group.canLeave)) return null;
  return <div className="social-hover-actions">
    {group.joinedByMe && confirming ? <>
      <span>Выйти из группы?</span>
      <ProfileAction icon="check" label="Подтвердить выход" disabled={busy}
        onClick={() => leave.mutate(undefined, { onSuccess: refresh, onSettled: () => setConfirming(false) })} />
      <ProfileAction icon="close" label="Отмена" disabled={busy} onClick={() => setConfirming(false)} />
    </> : group.joinedByMe ?
      <ProfileAction icon="person_remove" label="Выйти из группы" disabled={busy} onClick={() => setConfirming(true)} /> :
      <ProfileAction icon="person_add" label="Вступить в группу" disabled={busy} onClick={() => join.mutate(undefined, { onSuccess: refresh })} />}
    {(join.error || leave.error) && <div role="alert" className="error">{(join.error ?? leave.error)?.message}</div>}
  </div>;
}

function PreviewBadges({ badges }: { badges: ProfileBadge[] }) {
  const [all, setAll] = useState(false);
  return <div className="social-hover-badges">
    {(all ? badges : badges.slice(0, 6)).map(badge => <BadgeIcon key={badge.id} badge={badge} />)}
    {!all && badges.length > 6 && <button type="button" aria-label="Все значки" onClick={() => setAll(true)}>+{badges.length - 6}</button>}
  </div>;
}

function Preview({ viewerId, target, closing }: { viewerId: string; target: Target; closing: boolean }) {
  const { anchor, path, group } = target;
  const ref = useRef<HTMLElement>(null);
  const { data, refetch, isError, isFetching } = useQuery({
    queryKey: ["social-preview", viewerId, path],
    queryFn: ({ signal }) => api<SocialPreviewDTO>(path, { signal }),
    retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom;
      const above = below < panel.offsetHeight + 16 && rect.top > below;
      panel.style.maxHeight = Math.max(0, (above ? rect.top : below) - 16) + "px";
      panel.style.left = Math.max(8, Math.min(rect.left - 16, window.innerWidth - panel.offsetWidth - 8)) + "px";
      panel.style.top = (above ? rect.top - panel.offsetHeight - 6 : rect.bottom + 6) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [anchor, data]);
  if (!data || isError || !anchor.isConnected) return null;
  const { name, handle, avatarUrl, description, shared } = data;
  const href = (group ? "/c/" : "/u/") + handle;
  const refresh = () => void refetch();
  return <aside ref={ref} className="social-hover" data-closing={closing || undefined} aria-hidden={closing || undefined}
    aria-label={group ? "Карточка группы" : "Карточка пользователя"}>
    <div className="social-hover-banner">
      {data.bannerUrl && <AssetImage src={data.bannerUrl} preview="post" sizes="320px" alt="" />}
      {group ? <GroupAction group={data} refresh={refresh} refreshing={isFetching} /> :
        data.relationship && <FriendActions person={data} refresh={refresh} refreshing={isFetching} />}
    </div>
    <div className="social-hover-head">
      <Link to={href} aria-label={name}>
        <Avatar username={handle} displayName={name} url={avatarUrl} size={84} frame={data.avatarFrame} trackOnline={!group} />
      </Link>
      {data.status && <ProfileStatus value={data.status} owner={false} />}
    </div>
    <div className="social-hover-identity">
      <Link className="social-hover-name" to={href}><strong>{name}</strong></Link>
      <BadgeIcon badge={data.nicknameBadge} />
    </div>
    <Link className="social-hover-handle" to={href}>@{handle}</Link>
    {data.badges?.length ? <PreviewBadges badges={data.badges} /> : null}
    {data.userId && (data.relationship || data.userId === viewerId) && <NowPlaying ownerId={data.userId} hover />}
    {description && <p>{description}</p>}
    {shared && <div className="social-hover-friends" style={{ visibility: isFetching ? "hidden" : "visible" }}>
      <div aria-hidden="true">{shared.friends.map(friend =>
        <Avatar key={friend.username} username={friend.username} displayName={friend.displayName ?? undefined} url={friend.avatarUrl} size={24} />)}</div>
      <span>{group ? "Из ваших друзей подписаны" : shared.count === 1 ? "Общий друг" : "Общие друзья (" + shared.count + ")"}: {shared.friends.map((friend, i) =>
        <span key={friend.username}>{i > 0 && ", "}<Link to={"/u/" + friend.username}>{displayNameOf(friend)}</Link></span>)}
        {shared.count > shared.friends.length && " и ещё " + (shared.count - shared.friends.length)}
      </span>
    </div>}
  </aside>;
}

/** One listener for all profile links, including newly mounted rows in a windowed feed. */
export default function SocialHoverCard({ viewerId }: { viewerId: string }) {
  const [target, setTarget] = useState<Target>();
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    let pending: Target | undefined;
    let openTimer: number | undefined;
    let closeTimer: number | undefined;
    let releaseTimer: number | undefined;
    const keepOpen = () => {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    };
    const close = () => {
      clearTimeout(openTimer);
      keepOpen();
      if (!pending) return;
      pending = undefined;
      if (openTimer !== undefined) {
        openTimer = undefined;
        return;
      }
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) setTarget(undefined);
      else {
        setClosing(true);
        releaseTimer = window.setTimeout(() => setTarget(undefined), 100);
      }
    };
    const inCard = (node: EventTarget | null) => node instanceof Element && node.closest(".social-hover");
    const scheduleClose = () => {
      if (!pending || closeTimer !== undefined) return;
      closeTimer = window.setTimeout(close, 220);
    };
    const enter = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || event.buttons) return;
      if (inCard(event.target)) return keepOpen();
      const next = targetOf(event.target);
      // A button replaced by its success state may disappear without firing pointerout.
      if (!next) return scheduleClose();
      if (pending?.anchor === next.anchor) return keepOpen();
      close();
      pending = next;
      openTimer = window.setTimeout(() => {
        if (next.anchor.isConnected && next.anchor.matches(":hover")) {
          openTimer = undefined;
          clearTimeout(releaseTimer);
          setClosing(false);
          setTarget(next);
        }
        else close();
      }, 320);
    };
    const leave = (event: PointerEvent) => {
      if (!event.relatedTarget) scheduleClose();
    };
    const outside = (event: Event) => { if (pending && !inCard(event.target)) close(); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    const controller = new AbortController();
    const { signal } = controller;
    document.addEventListener("pointerover", enter, { signal });
    document.addEventListener("pointerout", leave, { signal });
    document.addEventListener("pointerdown", outside, { signal });
    document.addEventListener("keydown", escape, { signal });
    window.addEventListener("scroll", outside, { signal, capture: true });
    window.addEventListener("resize", close, { signal });
    window.addEventListener("blur", close, { signal });
    return () => { controller.abort(); clearTimeout(openTimer); clearTimeout(closeTimer); clearTimeout(releaseTimer); };
  }, []);
  return target ? <Preview key={target.path} target={target} viewerId={viewerId} closing={closing} /> : null;
}
