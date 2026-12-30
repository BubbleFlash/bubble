import BadgeIcon from "./BadgeIcon";
import { COMMENT_MAX_LENGTH, displayNameOf, type CommentDTO, type MusicTrackDTO } from "@commune/shared";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useAddComment, useComments, useDeleteComment } from "../hooks/usePosts";
import { useCommentLike } from "../hooks/useCommentLike";
import { ProfileAvatar } from "./Avatar";
import CommentInput from "./CommentInput";
import Icon from "./Icon";
import { LinkedText, LinkPreview } from "./LinkContent";
import RepostButton from "./RepostButton";
import CommentReportDialog from "./CommentReportDialog";
import HideContentButton from "./HideContentButton";
import { useAuth } from "../store/auth";
import { createImageDraftStore, useImageDraft } from "../hooks/useImageDraft";
import type { FeedCardState } from "../lib/feedWindow";
import MusicAttachmentPicker from "./MusicAttachmentPicker";
import MusicAttachments from "./MusicAttachments";
import PostImages from "./PostImages";
import { clipboardImageFiles } from "../lib/images";

function orderComments(items: CommentDTO[]) {
  const byId = new Map(items.map((comment) => [comment.id, comment]));
  const children = new Map<string, CommentDTO[]>();
  const roots: CommentDTO[] = [];
  for (const comment of byId.values()) {
    if (comment.parentId && byId.has(comment.parentId)) {
      const replies = children.get(comment.parentId) ?? [];
      replies.push(comment);
      children.set(comment.parentId, replies);
    } else {
      roots.push(comment);
    }
  }
  const rows: CommentDTO[] = [];
  const visit = (comment: CommentDTO) => {
    rows.push(comment);
    children.get(comment.id)?.forEach(visit);
  };
  roots.forEach(visit);
  return { rows, byId };
}

/** Mounted on first expansion; retained to preserve the draft and cached discussion. */
export default function InlineComments({ postId, focusedId, open = true, retained }: { postId: string; focusedId?: string; open?: boolean; retained?: FeedCardState }) {
  const add = useAddComment(postId);
  const [content, setContent] = useState(retained?.content ?? "");
  const [imageStore] = useState(() => retained && (retained.images ?? createImageDraftStore()));
  const images = useImageDraft(false, 2, imageStore);
  const [tracks, setTracks] = useState<MusicTrackDTO[]>(retained?.tracks ?? []);
  const [pickerOpen, setPickerOpen] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const [replying, setReplying] = useState<CommentDTO | undefined>(retained?.replying);
  useLayoutEffect(() => {
    if (!retained) return;
    retained.content = content;
    retained.tracks = tracks;
    retained.replying = replying;
    retained.images = imageStore;
  }, [retained, content, tracks, replying, imageStore]);
  const field = useRef<HTMLTextAreaElement>(null);
  const section = useRef<HTMLElement>(null);
  const [choosingPhoto, setChoosingPhoto] = useState(false);
  const drafting = Boolean(content || replying || images.images.length || tracks.length || choosingPhoto || pickerOpen || add.isPending);
  const comments = useComments(postId, focusedId, open, Boolean(retained), drafting);
  useEffect(() => {
    const input = file.current!;
    const cancel = () => setChoosingPhoto(false);
    input.addEventListener("cancel", cancel);
    return () => input.removeEventListener("cancel", cancel);
  }, []);
  const prefix = useId();
  const { rows, byId } = useMemo(() => orderComments([...(comments.data?.pages ?? [])].reverse().flat()), [comments.data]);
  const focused = Boolean(focusedId && byId.has(focusedId));
  const replyTo = useCallback((comment: CommentDTO) => {
    const name = displayNameOf(comment.author);
    setContent((draft) => {
      const oldPrefix = replying ? `${displayNameOf(replying.author)}, ` : "";
      const rest = oldPrefix && draft.startsWith(oldPrefix) ? draft.slice(oldPrefix.length) : draft;
      return `${name}, ${rest}`.slice(0, COMMENT_MAX_LENGTH);
    });
    setReplying(comment);
    field.current?.focus();
  }, [replying]);
  useEffect(() => {
    if (focused) section.current?.querySelector(".repost-linked-comment")?.scrollIntoView({ block: "center" });
  }, [focused, focusedId]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if ((!content.trim() && !images.images.length && !tracks.length) || add.isPending || images.busy || !images.ready) return;
    const name = replying && displayNameOf(replying.author);
    add.mutate({ content, imageUrls: images.images.map((image) => image.url!), musicTrackIds: tracks.map((track) => track.id), parentId: replying?.id, ...(name && content.startsWith(`${name},`) ? { mention: name } : {}) }, { onSuccess: () => {
      setContent((draft) => draft === content ? "" : draft);
      images.clear();
      setTracks([]);
      setReplying((comment) => comment?.id === replying?.id ? undefined : comment);
    } });
  };

  return (
    <section ref={section} className="inline-comments" aria-label="Комментарии" data-feed-keep={add.isPending || pickerOpen || choosingPhoto || undefined}>
      {(comments.isLoading || (comments.isFetching && rows.length === 0)) && <p role="status">Загрузка комментариев…</p>}
      {comments.isError && <p className="error" role="alert">{comments.error.message} <button type="button" className="link-btn" onClick={() => void comments.refetch()}>Попробовать снова</button></p>}
      {comments.isSuccess && !comments.isFetching && rows.length === 0 && <p className="muted inline-comments__empty">Комментариев пока нет.</p>}
      {comments.hasNextPage && <button type="button" className="btn btn-ghost" disabled={comments.isFetching} onClick={() => void comments.fetchNextPage()}>
        {comments.isFetchingNextPage ? "Загрузка…" : "Показать более ранние комментарии"}
      </button>}
      {rows.map((comment) => <CommentRow key={comment.id} comment={comment}
        prefix={prefix} focused={comment.id === focusedId} onReply={replyTo} />)}
      <form onSubmit={submit} data-comment-draft={open && drafting || undefined}>
        {replying && <div className="comment-reply-draft">
          <span>Ответ для {displayNameOf(replying.author)}</span>
          <button type="button" className="link-btn" onClick={() => { setReplying(undefined); field.current?.focus(); }}>Отменить</button>
        </div>}
        {images.images.length > 0 && <div className="image-draft">{images.images.map((image) => <div className="image-preview" key={image.id}><img src={image.preview} alt="Предпросмотр вложения" /><button type="button" className="image-remove" aria-label="Удалить изображение" onClick={() => images.remove(image.id)}>×</button>{image.pending && <span role="status">{image.progress === undefined ? "Подготовка…" : `Загрузка ${image.progress}%`}</span>}{image.error && <p role="alert">{image.error} <button type="button" onClick={() => images.retry(image)}>Повторить</button></p>}</div>)}</div>}
        {images.error && <p className="error" role="alert">{images.error}</p>}
        {tracks.map((track) => <div className="row" key={track.id}>{track.artist} — {track.title}<button type="button" onClick={() => setTracks((items) => items.filter((item) => item.id !== track.id))}>Убрать</button></div>)}
        <input ref={file} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={(event) => { setChoosingPhoto(false); const selected = Array.from(event.target.files ?? []); event.target.value = ""; if (selected.length) images.add(selected); }} />
        <CommentInput ref={field} value={content} onChange={setContent} pending={add.isPending || images.busy} canSubmit={Boolean(content.trim() || images.images.length || tracks.length) && images.ready} replying={Boolean(replying)} onImage={() => { setChoosingPhoto(true); file.current?.click(); }} onMusic={() => setPickerOpen(true)} onPaste={(event) => {
          const files = clipboardImageFiles(event.clipboardData);
          if (!files.length) return;
          if (!event.clipboardData.getData("text/plain")) event.preventDefault();
          if (!add.isPending && !images.busy) images.add(files);
        }} />
        {add.isError && <p className="error" role="alert">{add.error.message}</p>}
      </form>
      {pickerOpen && <MusicAttachmentPicker selected={tracks} onChange={setTracks} maxSelection={2} onClose={() => setPickerOpen(false)} />}
    </section>
  );
}

const CommentRow = memo(function CommentRow({ comment, prefix, focused, onReply }: {
  comment: CommentDTO;
  prefix: string;
  focused: boolean;
  onReply: (comment: CommentDTO) => void;
}) {
  const { toggle, error, reaction: { likedByMe, likeCount } } = useCommentLike(comment);
  const remove = useDeleteComment(comment.postId);
  const { user } = useAuth();
  const trigger = useRef<HTMLButtonElement>(null);
  const [reporting, setReporting] = useState(false);
  return (
    <div id={`${prefix}-${comment.id}`} tabIndex={-1} className={`inline-comment${comment.parentId ? " inline-comment--reply" : ""}${focused ? " repost-linked-comment" : ""}`}>
      <ProfileAvatar username={comment.author.username} displayName={comment.author.displayName} url={comment.author.avatarUrl} frame={comment.author.avatarFrame} size={28} />
      <div>
        <div className="repost-comment-meta">
          <Link to={`/u/${comment.author.username}`}>{displayNameOf(comment.author)}<BadgeIcon badge={comment.author.nicknameBadge} /></Link>
          <time className="muted inline-comment__time" dateTime={comment.createdAt}>{new Date(comment.createdAt).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" })}</time>
        </div>
        <p>{comment.mention && comment.content.startsWith(`${comment.mention.name},`) ? <>
          <Link to={`/u/${comment.mention.username}`}>{comment.mention.name}</Link><LinkedText text={comment.content.slice(comment.mention.name.length)} hashtags />
        </> : <LinkedText text={comment.content} hashtags />}</p><LinkPreview text={comment.content} />
        {Boolean(comment.imageUrls?.length) && <PostImages images={comment.imageUrls!} dimensions={comment.imageDimensions} alt="Изображение комментария" mobileCarouselFrom={2} />}
        {Boolean(comment.musicAttachments?.length) && <MusicAttachments attachments={comment.musicAttachments!} source={`comment:${comment.id}`} />}
        <div className="comment-actions">
          <button type="button" className={`btn btn-ghost comment-like${likedByMe ? " liked" : ""}`} aria-pressed={likedByMe} aria-label={`Нравится · ${likeCount}`} onClick={toggle}><Icon name="heart" size={15} filled={likedByMe} /> {likeCount}</button>
          <button type="button" className="btn btn-ghost" onClick={() => onReply(comment)}>Ответить{comment.replyCount ? ` · ${comment.replyCount}` : ""}</button>
          <RepostButton source={{ post: comment.postId, comment: comment.id }} />
          {user?.id !== comment.author.id && <button ref={trigger} type="button" className="btn btn-ghost comment-report" aria-label="Пожаловаться на комментарий" title="Пожаловаться на комментарий" onClick={() => setReporting(true)}><Icon name="flag" size={15} /></button>}
          <HideContentButton kind="comment" id={comment.id} mine={user?.id === comment.author.id} canHideForReview={comment.canHideForReview} />
          {user?.id === comment.author.id && <button type="button" className="btn btn-ghost comment-report" aria-label="Удалить комментарий" title="Удалить комментарий" disabled={remove.isPending} onClick={() => { if (window.confirm("Удалить комментарий? Ответы сохранятся.")) remove.mutate(comment.id); }}><Icon name="trash" size={15} /></button>}
        </div>
        {reporting && trigger.current && <CommentReportDialog postId={comment.postId} commentId={comment.id} trigger={trigger.current} onClose={() => setReporting(false)} />}
        {error && <p role="alert" className="error">{error.message}</p>}
        {remove.error && <p role="alert" className="error">{remove.error.message}</p>}
      </div>
    </div>
  );
});
