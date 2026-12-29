import { useMutation } from "@tanstack/react-query";
import { ReportFields } from "../components/ReportForm";
import BadgeIcon from "../components/BadgeIcon";
import type { BadgeSettings, CreateReportInput } from "@commune/shared";
import { BadgeEditor, ProfileBadges } from "../components/ProfileBadges";
import { DISPLAY_NAME_MAX_LENGTH, displayNameOf } from "@commune/shared";
import { useEffect, useRef, useState } from "react";
import { ProfileSkeleton } from "../components/Skeleton";
import type { ChangeEvent, FormEvent } from "react";
import { useParams } from "react-router-dom";
import Composer from "../components/Composer";
import Avatar from "../components/Avatar";
import ProfileAction from "../components/ProfileAction";
import PlusBadge from "../components/PlusBadge";
import PostList from "../components/PostList";
import ProfileMusic from "../components/ProfileMusic";
import { useProfile, useToggleFollow, useUpdateProfile, useUserPosts } from "../hooks/useSocial";
import { useBanUser, useUnbanUser } from "../hooks/useModeration";
import { useUploadImage } from "../hooks/useUpload";
import { validateImage } from "../lib/images";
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
  const update = useUpdateProfile();
  const upload = useUploadImage("avatar");
  const ban = useBanUser(username);
  const unban = useUnbanUser(username);
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [badgeSettings, setBadgeSettings] = useState<BadgeSettings>();
  const [bio, setBio] = useState("");
  const [photoError, setPhotoError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (editing) nameRef.current?.focus(); }, [editing]);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => setEditing(false), [username, me?.id]);
  const nickname = profile.data && displayNameOf(profile.data);
  useEffect(() => {
    document.title = `${nickname ?? "Профиль"} · Bubble`;
  }, [nickname, username]);

  if (profile.isLoading) return <ProfileSkeleton />;
  if (profile.isError || !profile.data) return <p className="error center">Пользователь не найден.</p>;

  const p = profile.data;
  const isMe = me?.id === p.id;
  const hiddenBadges = new Set(p.hiddenBadgeIds);
  const friendship: { icon: "person_remove" | "close" | "how_to_reg" | "person_add"; label: string } = p.followedByMe
    ? p.followsMe
      ? { icon: "person_remove", label: "Удалить из друзей" }
      : { icon: "close", label: "Отписаться" }
    : p.followsMe
      ? { icon: "how_to_reg", label: "Добавить в ответ" }
      : { icon: "person_add", label: "Добавить в друзья" };
  const photoBusy = upload.isPending || update.isPending;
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

  const startEditing = () => {
    update.reset();
    setBadgeSettings(p.badges?.length ? { hidden: p.hiddenBadgeIds ?? [], nickname: p.nicknameBadge?.id ?? null } : undefined);
    setDisplayName(displayNameOf(p));
    setBio(p.bio);
    setEditing(true);
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    update.mutate({ bio, displayName, badgeSettings }, { onSuccess: () => setEditing(false) });
  };

  const pickPhoto = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const problem = validateImage(file);
    if (problem) {
      setPhotoError(problem);
      return;
    }
    setPhotoError(null);
    upload.mutate(file, {
      onSuccess: ({ url }) =>
        update.mutate({ avatarUrl: url }, { onError: (err) => setPhotoError(err.message) }),
      onError: (err) => setPhotoError(err.message),
    });
  };

  return (
    <>
      <section className="card profile user-profile">
        {!isMe && <FeedMuteButton kind="users" name={p.username} />}
        <div className="profile-top">
          <div className="profile-id">
            <Avatar username={p.username} displayName={p.displayName} url={p.avatarUrl} frame={p.avatarFrame} size={72} trackOnline online={p.online} />
            <div>
              <div className="profile-name-row">
                {isMe && editing ? (
                  <input ref={nameRef} aria-label="Отображаемый ник" form="profile-edit" value={displayName}
                    maxLength={DISPLAY_NAME_MAX_LENGTH} required
                    onChange={(event) => setDisplayName(event.target.value)} />
                ) : <h1 className="profile-name"><span>{displayNameOf(p)}</span><BadgeIcon badge={p.nicknameBadge} /></h1>}
                <PlusBadge plus={p.plus} />
              </div>
              <span className="profile-username muted">@{p.username}</span>
              <p className="muted">Дата регистрации: {new Date(p.createdAt).toLocaleDateString("ru-RU")}</p>
            </div>
            {!editing && p.badges?.length ? <ProfileBadges badges={p.badges.filter(b => !hiddenBadges.has(b.id))} /> : null}
          </div>
          {isMe ? (
            !editing && (
              <ProfileAction icon="edit" label="Редактировать профиль" onClick={startEditing} />
            )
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


        {!isMe && p.avatarFrame?.imageId && <ReportFrame key={p.avatarFrame.imageId} imageId={p.avatarFrame.imageId} />}
        {isMe && editing && (
          <div className="row">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              hidden
              onChange={pickPhoto}
            />
            <ProfileAction icon="photo_camera" label="Изменить фото"
              onClick={() => fileRef.current?.click()} disabled={photoBusy} />
            {p.avatarUrl && (
              <ProfileAction icon="delete" label="Удалить фото" className="btn btn-ghost"
                onClick={() => update.mutate({ avatarUrl: null })} disabled={photoBusy} />
            )}
            {photoBusy && <span role="status">{upload.progress !== null
              ? `Загрузка ${upload.progress}%` : "Сохранение…"}</span>}
          </div>
        )}
        {photoError && <p className="error">{photoError}</p>}

        {isMe && editing ? (
          <form id="profile-edit" onSubmit={save} className="profile-edit">
            {p.badges?.length && badgeSettings ? <BadgeEditor badges={p.badges} value={badgeSettings} onChange={setBadgeSettings} /> : null}
            <textarea
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              maxLength={160}
              rows={3}
              placeholder="Расскажите о себе"
            />
            <div className="composer-footer">
              <span className="muted">{bio.length}/160</span>
              <span className="row">
                <ProfileAction icon="close" label="Закрыть редактирование" className="btn btn-ghost"
                  onClick={() => setEditing(false)} />
                <ProfileAction icon="check" label="Сохранить профиль" className="btn" type="submit"
                  disabled={photoBusy || !displayName.trim()} />
              </span>
            </div>
            {update.isError && <p className="error">{update.error.message}</p>}
          </form>
        ) : (
          <p className="profile-bio">
            {p.bio || (isMe ? "Добавьте описание, чтобы другие узнали о вас." : "")}
          </p>
        )}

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

        <ProfileFriends key={`${me?.id ?? "guest"}:${username.toLowerCase()}`} username={username} isMe={isMe} />
      </section>

      {me && <ProfileMusic key={`${me.id}:${p.id}`} username={p.username} viewerId={me.id} isMe={isMe} />}
      {isMe && !p.banned && <Composer />}
      <PostList inlineComments query={posts} emptyMessage="Записей пока нет." pinTarget={`/users/${encodeURIComponent(username)}`} />
    </>
  );
}
