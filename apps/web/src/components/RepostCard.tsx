import PollCard from "./PollCard";
import BadgeIcon from "./BadgeIcon";
import { displayNameOf, type RepostPreviewDTO } from "@commune/shared";
import { Link } from "react-router-dom";
import Avatar, { ProfileAvatar } from "./Avatar";
import Icon from "./Icon";
import PostImages from "./PostImages";
import PostText from "./PostText";
import MusicAttachments from "./MusicAttachments";
import FeedPinButton from "./FeedPinButton";

export default function RepostCard({
  preview,
  source,
  guest = false,
  pollReadOnly = guest,
}: {
  preview: RepostPreviewDTO;
  source: string;
  guest?: boolean;
  pollReadOnly?: boolean;
}) {
  const postLink = (id: string, commentId?: string) =>
    guest ? "/login" : `/posts/${id}${commentId ? `?comment=${commentId}#comment-${commentId}` : ""}`;

  if (preview.kind === "unavailable") {
    return <div className="repost-card repost-card--notice"><Icon name="lock" size={17} /> Исходная запись или комментарий недоступны.</div>;
  }
  if (preview.kind === "link") {
    return <div className="repost-card repost-card--notice"><Link to={postLink(preview.postId)}>Открыть предыдущую запись</Link></div>;
  }

  const { author, imageUrls = [], musicAttachments = [] } = preview;
  const comment = preview.kind === "comment";
  return (
    <aside className="repost-card" aria-label={preview.kind === "comment" ? "Цитата комментария" : "Исходная запись"}>
      <div className="repost-card__header">
        {preview.kind === "post" && preview.community ? <Link to={`/c/${preview.community.slug}`}><Avatar preview username={preview.community.slug} displayName={preview.community.name} url={preview.community.avatarUrl} size={30} /></Link> : <ProfileAvatar username={author.username} displayName={author.displayName} url={author.avatarUrl} frame={author.avatarFrame} size={30} online={author.online} />}
        <div>
          {preview.kind === "post" && preview.community ? <Link to={`/c/${preview.community.slug}`} className="user-link community-name">{preview.community.name}</Link> : <Link to={`/u/${author.username}`} className="user-link">{displayNameOf(author)}<BadgeIcon badge={author.nicknameBadge} /></Link>}
          <Link className="repost-card__date" to={postLink(preview.postId, preview.kind === "comment" ? preview.commentId : undefined)}>
            {preview.kind === "comment" ? "Комментарий" : "Запись"} · <time dateTime={preview.createdAt}>{new Date(preview.createdAt).toLocaleDateString("ru-RU")}</time>
          </Link>
        </div>
        {!guest && preview.kind === "post" && <FeedPinButton postId={preview.postId} />}
      </div>
      {preview.content && <PostText text={preview.content} />}
      {imageUrls.length > 0 && <PostImages images={imageUrls} adult={preview.adult} dimensions={preview.imageDimensions}
        alt={comment ? "Изображение комментария" : `Изображение пользователя ${displayNameOf(author)}`}
        mobileCarouselFrom={comment ? 2 : undefined} />}
      {preview.kind === "post" && preview.poll && <PollCard poll={preview.poll} target={{ kind: "post", id: preview.postId }} disabled={pollReadOnly} denial={preview.interactionDenied} />}
      {musicAttachments.length > 0 && (
        guest
          ? musicAttachments.map((track) => <p className="muted" key={track.id}>{track.unavailable ? "Трек недоступен" : `${track.artist} — ${track.title}`}</p>)
          : <MusicAttachments attachments={musicAttachments} source={`${source}:${comment ? preview.commentId : preview.postId}`} />
      )}
      {preview.kind === "post" && (
        <>
          {preview.repost && <RepostCard preview={preview.repost} source={source} guest={guest} pollReadOnly={pollReadOnly} />}
          {preview.community && author.id && <p className="muted community-post-author">
            <Link to={`/u/${author.username}`}>{displayNameOf(author)}<BadgeIcon badge={author.nicknameBadge} /></Link>
            {preview.hideAuthor && <span title="Автор скрыт для остальных пользователей" aria-label="Автор скрыт для остальных пользователей"><Icon name="eye-off" size={15} /></span>}
          </p>}
        </>
      )}
    </aside>
  );
}
