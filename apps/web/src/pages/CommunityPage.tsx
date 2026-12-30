import "../styles/profile.css";
import AssetImage from "../components/AssetImage";
import { EditableProfileImage, ViewableAvatar } from "../components/ProfileImageCropper";
import { AboutSection } from "../components/ProfileDetails";
import CommunityEditor from "../components/CommunityEditor";
import { useAuth } from "../store/auth";
import { pluralRu } from "../lib/plural";
import { Link, useLocation, useParams } from "react-router-dom";
import { CardsSkeleton } from "../components/Skeleton";
import Composer from "../components/Composer";
import PostList from "../components/PostList";
import { useUpdateCommunity, useCommunity, useCommunityMembers, useCommunityPosts, useMembership } from "../hooks/useCommunities";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import Avatar from "../components/Avatar";
import ProfileAction from "../components/ProfileAction";
import CommunityManagement from "../components/CommunityManagement";
import { COMMUNITY_ROLES } from "../lib/communityRoles";
import { BANNER_ASPECT } from "@commune/shared";
import FeedMuteButton from "../components/FeedMuteButton";
import { getPageScroller } from "../lib/scrollToTop";

export default function CommunityPage() {
  const { slug = "" } = useParams();
  const { user } = useAuth();
  return <CommunityView key={`${user?.id}:${slug}`} slug={slug} />;
}

function CommunityView({ slug }: { slug: string }) {
  const community = useCommunity(slug);
  const team = useCommunityMembers(slug, "team", "", true);
  const posts = useCommunityPosts(slug);
  const location = useLocation();
  const restored = useRef(false);
  const scroll = (location.state as { restoreCommunityScroll?: { scrollY: number; mainScroll: number; postId?: string; postTop?: number } } | null)?.restoreCommunityScroll;
  useLayoutEffect(() => {
    if (restored.current || !scroll || !community.data || !posts.data) return;
    restored.current = true;
    requestAnimationFrame(() => {
      const page = getPageScroller();
      page?.scrollTo({ top: scroll.scrollY, behavior: "instant" });
      document.getElementById("main")?.scrollTo({ top: scroll.mainScroll, behavior: "instant" });
      requestAnimationFrame(() => {
        const card = [...document.querySelectorAll<HTMLElement>("[data-post-id]")].find((element) => element.dataset.postId === scroll.postId);
        if (card && typeof scroll.postTop === "number") page?.scrollBy({ top: card.getBoundingClientRect().top - scroll.postTop, behavior: "instant" });
      });
    });
  }, [scroll, community.data, posts.data]);
  const { join, leave } = useMembership(slug);
  const update = useUpdateCommunity(slug);
  const [editing, setEditing] = useState(false);
  const [managing, setManaging] = useState(false);

  if (community.isLoading) return <CardsSkeleton count={2} />;
  if (community.isError || !community.data) {
    return (
      <p className="error center">

        Группа не найдена. <Link to="/communities">Смотреть группы</Link>
      </p>
    );
  }

  const c = community.data;
  const busy = join.isPending || leave.isPending;
  const editable = c.actions.editAppearance;
  const avatar = <Avatar username={c.slug} displayName={c.name} url={c.avatarUrl} size={144} loading="eager" sizes="(max-width: 650px) 88px, 144px" preview />;
  const managers = team.data?.pages.flatMap(page => page.items) ?? [];
  const canOpenManagement = c.actions.manageMembers || c.actions.manageBans;

  function editAppearance() {
    setManaging(false);
    setEditing(true);
  }

  return (
    <>
      <Link to="/communities" className="muted">← Все группы</Link>
      <section className="card profile user-profile community-head">
        <div className="profile-top" style={{ "--banner-aspect": BANNER_ASPECT } as CSSProperties}>
          {editable && c.bannerUrl && <EditableProfileImage banner groupUpdate={update} />}
          {c.bannerUrl && <AssetImage className="profile-banner" src={c.bannerUrl} preview="post" sizes="(max-width: 650px) 100vw, 680px" alt="" />}
          <div className="profile-id">
            {editable ? <EditableProfileImage groupUpdate={update}>{avatar}</EditableProfileImage> :
              <ViewableAvatar src={c.avatarUrl} alt={`Фото группы ${c.name}`}>{avatar}</ViewableAvatar>}
            <div className="profile-identity">
              <h1 className={`profile-name community-head__name${c.name.length > 24 ? " community-head__name--long" : ""}`}>{c.name}</h1>
              <p className="muted community-head__meta">
                c/{c.slug} · {c.memberCount} {pluralRu(c.memberCount, "участник", "участника", "участников")}
                {c.myRole && <> · <span className="community-head__role">{COMMUNITY_ROLES[c.myRole]}</span></>}
              </p>
            </div>
          </div>
          <div className="row community-head__actions">
            {editable && !c.bannerUrl && <EditableProfileImage banner empty groupUpdate={update} />}
            {editable && <ProfileAction icon="edit" label="Редактировать группу" onClick={editAppearance} />}
            {canOpenManagement && <ProfileAction icon="settings" label="Управление группой" onClick={() => setManaging(true)} />}
            {c.myRole !== "owner" &&
              (c.joinedByMe ? (
                <ProfileAction icon="person_remove" label="Выйти из группы" disabled={busy} onClick={() => { if (window.confirm("Выйти из группы?")) leave.mutate(); }} />
              ) : (
                <ProfileAction icon="person_add" label="Вступить в группу" className="btn" disabled={busy} onClick={() => join.mutate()} />
              ))}
          </div>
        </div>
        <AboutSection title="О группе" summary={c.description}>
          {c.description.trim() && <p className="profile-bio">{c.description}</p>}
          <dl><div><dt>Дата создания</dt><dd>{new Date(c.createdAt).toLocaleDateString("ru-RU")}</dd></div></dl>
        </AboutSection>
        <FeedMuteButton kind="communities" name={c.slug} />
        {(join.isError || leave.isError) && <p className="error">{(join.error ?? leave.error)?.message}</p>}
      </section>
      {editing && editable && <CommunityEditor community={c} onClose={() => setEditing(false)} />}
      <div className="profile-panels">
        <section className="card community-team-panel" aria-label="Управляющие группы">
          <strong className="profile-friends-heading">Управляющие</strong>
          {team.isLoading && <p className="muted">Загрузка…</p>}
          {team.isError && <p className="error">Не удалось загрузить управляющих. <button className="btn btn-ghost" onClick={() => void team.refetch()}>Повторить</button></p>}
          {team.isSuccess && !managers.length && <p className="muted">Управляющие не указаны.</p>}
          <div className="community-team">
            {managers.map(person => <Link className="friend-preview community-team__person" key={person.id} to={`/u/${person.username}`}>
              <Avatar username={person.username} displayName={person.displayName ?? undefined} url={person.avatarUrl} frame={person.avatarFrame} size={48} trackOnline />
              <strong>{person.displayName || person.username}</strong>
              <small className="muted">{person.note || COMMUNITY_ROLES[person.role]}</small>
            </Link>)}
          </div>
          {team.hasNextPage && <button className="btn btn-ghost" disabled={team.isFetchingNextPage} onClick={() => void team.fetchNextPage()}>Показать ещё</button>}
        </section>
      </div>
      {managing && canOpenManagement && <CommunityManagement community={c} onClose={() => setManaging(false)} onEditAppearance={editAppearance} />}

      {c.actions.publish ? (
        <Composer communitySlug={c.slug} />
      ) : (
        <p className="muted center">{!c.joinedByMe && c.permissions.publish === "member"
          ? "Вступите в группу, чтобы публиковать записи."
          : "Ваша роль не позволяет публиковать записи в этой группе."}</p>
      )}
      <PostList inlineComments communitySource={`/c/${encodeURIComponent(slug)}`} query={posts} emptyMessage="Записей пока нет. Начните обсуждение." pinTarget={`/communities/${encodeURIComponent(slug)}`} />
    </>
  );
}
