import { useMutation } from "@tanstack/react-query";
import { ReportFields } from "../components/ReportForm";
import BadgeIcon from "../components/BadgeIcon";
import "../styles/profile.css";
import AssetImage from "../components/AssetImage";
import ProfileEditor from "../components/ProfileEditor";
import { ProfileAbout } from "../components/ProfileDetails";
import ProfileStatus from "../components/ProfileStatus";
import { ProfileBadges } from "../components/ProfileBadges";
import { BANNER_ASPECT, displayNameOf, type CreateReportInput } from "@commune/shared";
import { useEffect, useState, type CSSProperties } from "react";
import { ProfileSkeleton } from "../components/Skeleton";
import { useParams } from "react-router-dom";
import Composer from "../components/Composer";
import { EditableProfileImage, ViewableAvatar } from "../components/ProfileImageCropper";
import Avatar from "../components/Avatar";
import ProfileAction from "../components/ProfileAction";
import PlusBadge from "../components/PlusBadge";
import PostList from "../components/PostList";
import ProfileMusic from "../components/ProfileMusic";
import { useProfile, useToggleFollow, useUserPosts } from "../hooks/useSocial";
import { useBanUser, useUnbanUser } from "../hooks/useModeration";
import { useAuth } from "../store/auth";
import ProfileFriends from "../components/ProfileFriends";
import { usePersonalBlock } from "../hooks/useInteraction";
import { api, showInteractionDenial } from "../lib/api";
import FeedMuteButton from "../components/FeedMuteButton";

function ReportFrame({ imageId }: { imageId: string }) {
  const [open, setOpen] = useState(false);
  const report = useMutation({
    mutationFn: (body: CreateReportInput) => api("/avatar-frames/" + imageId + "/report", { method: "POST", body }),
  });
  return open
    ? <ReportFields subject="рамку аватара" report={report} onClose={() => setOpen(false)} />
    : <button type="button" className="link-btn" onClick={() => setOpen(true)}>Пожаловаться на рамку</button>;
}

export default function ProfilePage() {
  const { username = "" } = useParams();
  const { user: me } = useAuth();
  const profile = useProfile(username, Boolean(username), true);
  const posts = useUserPosts(username);
  const follow = useToggleFollow(username);
  const personal = usePersonalBlock(username);
  const ban = useBanUser(username);
  const unban = useUnbanUser(username);
  const [editing, setEditing] = useState(false);
  const nickname = profile.data && displayNameOf(profile.data);
  useEffect(() => {
    document.title = `${nickname ?? "Профиль"} · Bubble`;
  }, [nickname, username]);

  if (profile.isLoading) return <ProfileSkeleton />;
  if (profile.isError || !profile.data) return <p className="error center">Пользователь не найден.</p>;

  const p = profile.data;
  const isMe = me?.id === p.id;
  const avatar = <Avatar username={p.username} displayName={p.displayName} url={p.avatarUrl} frame={p.avatarFrame}
    size={144} loading="eager" sizes="(max-width: 650px) 88px, 144px" trackOnline online={p.online} />;
  const status = <ProfileStatus value={p.status} owner={isMe} />;
  const hiddenBadges = new Set(p.hiddenBadgeIds);
  const friendship: { icon: "person_remove" | "close" | "how_to_reg" | "person_add"; label: string } = p.followedByMe
    ? p.followsMe
      ? { icon: "person_remove", label: "Удалить из друзей" }
      : { icon: "close", label: "Отписаться" }
    : p.followsMe
      ? { icon: "how_to_reg", label: "Добавить в ответ" }
      : { icon: "person_add", label: "Добавить в друзья" };
  const isAdmin = me?.role === "admin";
  const isStaff = isAdmin || me?.role === "moderator";
  const personalBlockLabel = p.blockedByMe
    ? (isStaff ? "Разблокировать для себя" : "Разблокировать пользователя")
    : (isStaff ? "Заблокировать для себя" : "Заблокировать пользователя");

  const suspend = () => {
    if (!window.confirm(`Забанить ${displayNameOf(p)}? Пользователь выйдет из аккаунта и не сможет публиковать записи.`))
      return;
    const removePosts = window.confirm("Также удалить все записи пользователя?");
    ban.mutate(removePosts);
  };

  return (
    <>
      <section className="card profile user-profile">
        <div className="profile-top" style={{ "--banner-aspect": BANNER_ASPECT } as CSSProperties}>
          {isMe && p.bannerUrl && <EditableProfileImage banner />}
          {p.bannerUrl && <AssetImage className="profile-banner" src={p.bannerUrl} preview="post" sizes="(max-width: 650px) 100vw, 680px" alt="" />}
          <div className="profile-id">
            {isMe ? <EditableProfileImage>{avatar}</EditableProfileImage> :
              <ViewableAvatar src={p.avatarUrl} alt={`Фото профиля ${displayNameOf(p)}`}>{avatar}</ViewableAvatar>}
            {p.bannerUrl && status}
            <div className="profile-identity">
              <div className="profile-name-row">
                <h1 className="profile-name"><span>{displayNameOf(p)}</span><BadgeIcon badge={p.nicknameBadge} /></h1>
                <PlusBadge plus={p.plus} />
              </div>
              <span className="profile-username muted">@{p.username}</span>
              {!p.bannerUrl && status}
            </div>
            {p.badges?.length ? <ProfileBadges badges={p.badges.filter(b => !hiddenBadges.has(b.id))} /> : null}
          </div>
          {isMe ? (
            <div className="row">
              {!p.bannerUrl && <EditableProfileImage banner empty />}
              <ProfileAction icon="edit" label="Редактировать профиль" onClick={() => setEditing(true)} />
            </div>
          ) : (
            <div className="row">
              {p.interactionDenied ? <ProfileAction icon="mail" label="Сообщение" onClick={() => showInteractionDenial(p.interactionDenied!)} /> : <ProfileAction icon="mail" label="Сообщение" to={`/messages?to=${encodeURIComponent(p.username)}`} />}
              <ProfileAction icon={p.blockedByMe ? "lock_open" : "block"} label={personalBlockLabel} disabled={personal.isPending} onClick={() => { if (p.blockedByMe || window.confirm("Заблокировать пользователя? Дружба и подписки будут удалены.")) personal.mutate(!p.blockedByMe); }} />
              <ProfileAction
                {...friendship}
                className={p.followedByMe ? "btn btn-outline" : "btn"}
                onClick={() => {
                  if (p.interactionDenied) return showInteractionDenial(p.interactionDenied);
                  if (p.followedByMe && p.followsMe && !window.confirm("Удалить пользователя из друзей? Вы отпишетесь от него.")) return;
                  follow.mutate(!p.followedByMe);
                }}
                disabled={follow.isPending}
              />
            </div>
          )}
        </div>
        <ProfileAbout bio={p.bio} details={p.details} createdAt={p.createdAt} />

        {!isMe && p.avatarFrame?.imageId && <ReportFrame key={p.avatarFrame.imageId} imageId={p.avatarFrame.imageId} />}
        {!isMe && <FeedMuteButton kind="users" name={p.username} />}
        {p.interactionDenied && <p className="muted">Личное взаимодействие ограничено.</p>}
        {personal.isError && <p className="error">{personal.error.message}</p>}
        {follow.isError && <p className="error">{follow.error.message}</p>}

        {p.banned && <p className="suspended">Этот аккаунт заблокирован.</p>}
        {isAdmin && !isMe && p.role !== "admin" && (
          <div className="row">
            {p.banned ? (
              <ProfileAction icon="shield-check" label="Разбанить пользователя"
                onClick={() => unban.mutate()} disabled={unban.isPending} />
            ) : (
              <ProfileAction icon="shield-ban" label="Забанить пользователя" className="btn btn-danger"
                onClick={suspend} disabled={ban.isPending} />
            )}
          </div>
        )}
        {(ban.isError || unban.isError) && (
          <p className="error">{(ban.error ?? unban.error)?.message}</p>
        )}
      </section>
      {isMe && editing && <ProfileEditor profile={p} onClose={() => setEditing(false)} />}
      {me && <div className="profile-panels">
        <ProfileMusic username={p.username} ownerId={p.id} viewerId={me.id} isMe={isMe} />
        <ProfileFriends username={p.username} isMe={isMe} />
      </div>}
      {isMe && !p.banned && <Composer />}
      <PostList inlineComments query={posts} emptyMessage="Записей пока нет." pinTarget={`/users/${encodeURIComponent(username)}`} />
    </>
  );
}
