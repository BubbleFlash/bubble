import BadgeIcon from "./BadgeIcon";
import { displayNameOf } from "@commune/shared";
import { Link } from "react-router-dom";
import Avatar from "./Avatar";
import { useFriends, useFriendsAccess } from "../hooks/useSocial";
import { ApiError } from "../lib/api";

export default function ProfileFriends({ username, isMe }: { username: string; isMe: boolean }) {
  const access = useFriendsAccess(username);
  const allowed = Boolean(
    access.isFetchedAfterMount && !access.isFetching && !access.isError && access.data?.canView,
  );
  const friends = useFriends(username, "", allowed, 6, true);
  const denied = friends.error instanceof ApiError && friends.error.status === 403;
  if (access.isFetching) return <section className="card profile-friends-preview" aria-busy="true"><strong className="profile-friends-heading">Друзья</strong><p className="muted">Загрузка друзей…</p></section>;
  if (access.isError)
    return (
      <div className="card profile-friends-preview error">
        Не удалось загрузить друзей.{" "}
        <button type="button" className="btn btn-ghost" onClick={() => void access.refetch()}>
          Повторить
        </button>
      </div>
    );
  if (!allowed || !access.data?.canView || denied) return null;
  const people = friends.data?.pages[0]?.items ?? [];
  return (
    <section className="card profile-friends-preview" aria-label="Друзья">
      <Link
        className="profile-friends-heading"
        to={isMe ? "/friends" : `/friends/${encodeURIComponent(username)}`}
      >
        Друзья: {access.data.count}
      </Link>
      {friends.isLoading && <p className="muted">Загрузка…</p>}
      {friends.isError && !denied && (
        <p className="error">
          Не удалось загрузить друзей.{" "}
          <button type="button" className="btn btn-ghost" onClick={() => void friends.refetch()}>
            Повторить
          </button>
        </p>
      )}
      {people.length > 0 && (
        <div className="friends-preview-grid">
          {people.slice(0, 6).map((person) => (
            <Link
              className="friend-preview"
              key={person.id}
              to={`/u/${encodeURIComponent(person.username)}`}
            >
              <Avatar username={person.username} displayName={person.displayName} url={person.avatarUrl} frame={person.avatarFrame} size={42} trackOnline online={person.online} />
              <span title={displayNameOf(person)}><span>{displayNameOf(person)}</span><BadgeIcon badge={person.nicknameBadge} /></span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
