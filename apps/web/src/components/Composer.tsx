import { useEffect, useId, useRef, useState } from "react";
import type { ChangeEvent, ClipboardEvent, FormEvent } from "react";
import { useCreatePost } from "../hooks/usePosts";
import { useOwnModerationNotices } from "../hooks/useModeration";
import { useImageDraft } from "../hooks/useImageDraft";
import { useImageDrop } from "../hooks/useImageDrop";
import ImageDropHint from "./ImageDropHint";
import { COMMUNITY_POST_LENGTH, FREE_POST_LENGTH, PLUS_POST_LENGTH } from "@commune/shared";
import { useAuth } from "../store/auth";
import Icon from "./Icon";
import MusicAttachmentPicker from "./MusicAttachmentPicker";
import { LinkPreview } from "./LinkContent";
import PollEditor, { PollAttachment } from "./PollEditor";
import { pollInputSchema, type PollInput } from "@commune/shared";
import type { MusicTrackDTO } from "@commune/shared";
import EmojiInputButton from "./EmojiInputButton";
import TextareaResizeHandle from "./TextareaResizeHandle";
import { usesMobileKeyboard } from "../lib/mobileKeyboard";
import { clipboardImageFiles } from "../lib/images";
import { useGrowingTextarea } from "../hooks/useGrowingTextarea";

export default function Composer({ communitySlug }: { communitySlug?: string }) {
  const notices = useOwnModerationNotices();
  if (notices.data?.publishing) return null;
  if (notices.isLoading) return <div className="card sk-composer" aria-hidden="true">
    <span className="sk" /><span className="sk sk-pill" />
  </div>;
  return <PostComposer communitySlug={communitySlug} />;
}

function PostAudienceMenu({ adult, friendsOnly, onAdultChange, onFriendsChange }: {
  adult: boolean;
  friendsOnly?: boolean;
  onAdultChange: (value: boolean) => void;
  onFriendsChange?: (value: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && event.target !== document.body && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
    };
  }, [open]);
  const label = friendsOnly ? (adult ? "Друзья · 18+" : "Только друзья") : adult ? "18+" : "Для всех";
  return <div ref={root} className="post-audience" onKeyDown={event => {
    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
  }}>
    <button ref={trigger} className="btn btn-ghost post-audience__trigger" type="button" aria-label={`Видимость записи: ${label}`} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(current => !current)}>{label}<Icon name="chevron-down" size={14} /></button>
    {open && <div id={id} role="group" aria-label="Видимость записи" className="post-audience__menu">
      {onFriendsChange && <label><input className="aero-checkbox" type="checkbox" checked={friendsOnly} onChange={event => onFriendsChange(event.target.checked)} /> Только друзья</label>}
      <label><input className="aero-checkbox" type="checkbox" aria-label="Фото 18+" checked={adult} onChange={event => onAdultChange(event.target.checked)} /> 18+</label>
    </div>}
  </div>;
}

function PostComposer({ communitySlug }: { communitySlug?: string }) {
  const { user } = useAuth();
  const maxLength = communitySlug ? COMMUNITY_POST_LENGTH : user?.plus ? PLUS_POST_LENGTH : FREE_POST_LENGTH;
  const [content, setContent] = useState("");
  const [poll, setPoll] = useState<PollInput>();
  const [pollEditorOpen, setPollEditorOpen] = useState(false);
  const [music, setMusic] = useState<MusicTrackDTO[]>([]);
  const [musicPickerOpen, setMusicPickerOpen] = useState(false);
  const imageDraft = useImageDraft();
  const [privatePost, setPrivatePost] = useState(false);
  const [hideAuthor, setHideAuthor] = useState(false);
  const [adult, setAdult] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  useGrowingTextarea(textRef, content);
  const create = useCreatePost();
  const drop = useImageDrop(imageDraft.add, create.isPending);
  const pickImage = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length) imageDraft.add(files);
  };
  const onPaste = (e: ClipboardEvent) => { const files = clipboardImageFiles(e.clipboardData); if (files.length) { e.preventDefault(); imageDraft.add(files); } };

  const canPost = (!poll || pollInputSchema.safeParse(poll).success) && (content.trim().length > 0 || imageDraft.images.length > 0 || music.length > 0 || Boolean(poll)) && !imageDraft.busy && imageDraft.ready;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!canPost || create.isPending || pollEditorOpen || musicPickerOpen) return;
    create.mutate(
      {
        content,
        imageUrls: imageDraft.images.map((image) => image.url!),
        musicTrackIds: music.map((track) => track.id),
        adult,
        ...(poll ? { poll } : {}),
        ...(communitySlug ? { hideAuthor } : {}),
        ...(communitySlug ? { community: communitySlug } : {}),
        ...(privatePost && !communitySlug ? { visibility: "friends" } : {}),
      },
      {
        onSuccess: () => {
          if (textRef.current) textRef.current.style.height = "";
          setContent("");
          setMusic([]);
          setPoll(undefined);
          imageDraft.clear();
          setPrivatePost(false);
          setHideAuthor(false);
          setAdult(false);
        },
      },
    );
  };

  return (
    <>
    <form
      className="card composer"
      onSubmit={submit}
      {...drop.handlers}
    >
      <div className="composer-row">
        <div className="image-drop-field">
        <textarea
          ref={textRef}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="Напишите что - нибудь..."
          maxLength={maxLength}
          rows={2}
          aria-label="Написать запись"
          enterKeyHint="enter"
          onPaste={onPaste}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing || usesMobileKeyboard()) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
        />
        <EmojiInputButton field={textRef} value={content} onChange={setContent} maxLength={maxLength} disabled={create.isPending} />
        <TextareaResizeHandle field={textRef} disabled={create.isPending} />
        {drop.dragging && <ImageDropHint />}
        </div>
      </div>

      <LinkPreview text={content} />
      {imageDraft.images.length > 0 && <div className="image-draft">{imageDraft.images.map((image) => <div className="image-preview" key={image.id}><img src={image.preview} alt="Предпросмотр вложения" /><button type="button" className="image-remove" aria-label="Удалить изображение" onClick={() => imageDraft.remove(image.id)}>×</button>{image.pending && <span role="status">{image.progress === undefined ? "Подготовка…" : `Загрузка ${image.progress}%`}</span>}{image.error && <p className="error" role="alert">{image.error} <button type="button" onClick={() => imageDraft.retry(image)}>Повторить</button></p>}</div>)}</div>}
      {imageDraft.error && <p className="error" role="alert">{imageDraft.error}</p>}

      {music.length > 0 && <div className="music-attachments">{music.map((track) => <div className="music-attachments__row" key={track.id}><div className="music-page__track-info"><strong>{track.title}</strong><span>{track.artist}</span></div><button type="button" className="btn btn-ghost" aria-label={`Удалить ${track.title}`} onClick={() => setMusic((tracks) => tracks.filter((item) => item.id !== track.id))}>×</button></div>)}</div>}
      {poll && <PollAttachment value={poll} onEdit={() => setPollEditorOpen(true)} onRemove={() => setPoll(undefined)} disabled={create.isPending} />}
      {musicPickerOpen && <MusicAttachmentPicker selected={music} onChange={setMusic} onClose={() => setMusicPickerOpen(false)} allowUpload />}
      <div className="composer-footer">
        <div className="row composer-controls">
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            multiple
            hidden
            onChange={pickImage}
          />
          <button
            type="button"
            className="btn btn-ghost composer-attachment"
            onClick={() => fileRef.current?.click()}
            disabled={imageDraft.images.length >= 10}
            aria-label="Прикрепить изображение"
            title="Прикрепить изображение"
          >
            <Icon name="image" size={20} />
          </button>
          <button type="button" className="btn btn-ghost composer-attachment" aria-label="Прикрепить музыку" title="Прикрепить музыку" onClick={() => setMusicPickerOpen(true)}><Icon name="music" size={20} /></button>
          <button type="button" className="btn btn-ghost composer-attachment" aria-label="Опрос" title="Опрос" disabled={create.isPending} aria-haspopup="dialog" onClick={() => setPollEditorOpen(true)}><Icon name="chart" size={20} /></button>
          <PostAudienceMenu adult={adult} friendsOnly={!communitySlug && privatePost} onAdultChange={setAdult} onFriendsChange={communitySlug ? undefined : setPrivatePost} />
          {communitySlug && <label className="row post-visibility"><input className="aero-checkbox" type="checkbox" checked={hideAuthor} onChange={(e) => setHideAuthor(e.target.checked)} /> Скрыть автора</label>}
        </div>
        <button className="btn" disabled={create.isPending || !canPost}>
          {create.isPending ? "Публикация…" : "Опубликовать"}
        </button>
      </div>
      {create.isError && <p className="error" role="alert">{create.error.message}</p>}
    </form>
    {pollEditorOpen && <PollEditor initial={poll} onSave={(value) => { setPoll(value); setPollEditorOpen(false); }} onClose={() => setPollEditorOpen(false)} />}
    </>
  );
}
