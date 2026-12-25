import { interactionText, showInteractionDenial } from "../lib/api";
import BadgeIcon from "../components/BadgeIcon";
import { useProfile } from "../hooks/useSocial";
import { displayNameOf, type ConversationDTO, type ForwardedFromDTO, type MessageDTO, type ReplyPreviewDTO } from "@commune/shared";
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { RowsSkeleton, ThreadSkeleton } from "../components/Skeleton";
import type { FormEvent, KeyboardEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { MESSAGE_MAX_LENGTH, pollInputSchema, type PollInput, type MusicTrackDTO } from "@commune/shared";
import Avatar from "../components/Avatar";
import MusicAttachmentPicker from "../components/MusicAttachmentPicker";
import MusicAttachments from "../components/MusicAttachments";
import MessageImages from "../components/MessageImages";
import RepostCard from "../components/RepostCard";
import EmojiText from "../components/EmojiText";
import MessageContextMenu from "../components/MessageContextMenu";
import { EmojiIcon } from "../components/EmojiInputButton";
import EmojiPickerLoading from "../components/EmojiPickerLoading";
import { LinkedText, LinkPreview, splitLinks } from "../components/LinkContent";
import { useImageDraft } from "../hooks/useImageDraft";
import { useImageDrop } from "../hooks/useImageDrop";
import ImageDropHint from "../components/ImageDropHint";
import Icon from "../components/Icon";
import PollEditor, { PollAttachment } from "../components/PollEditor";
import PollCard from "../components/PollCard";
import SendButton from "../components/SendButton";
import PlusBadge from "../components/PlusBadge";
import { api } from "../lib/api";
import { useQueryClient } from "@tanstack/react-query";
import {
  PENDING_PREFIX,
  useChangeMessage,
  useConversations,
  refreshMessageQueries,
  updateLatestThreadPage,
  useMarkRead,
  useSendMessage,
  useStartChat,
  useThread,
  type MessageDraft,
} from "../hooks/useMessages";
import { joinConversation, noteTyping, stopTyping, useRealtime } from "../lib/realtime";
import { useAuth } from "../store/auth";
import { createId } from "../lib/uuid";
import { isConversationMuted } from "../lib/sound";
import { sessionGeneration } from "../lib/browserSession";
import { usesMobileKeyboard } from "../lib/mobileKeyboard";

const EmojiPicker = lazy(() => import("../components/EmojiPicker"));

function MessageText({ text }: { text: string }) {
  return <LinkedText text={text} hashtags renderText={(value) => <EmojiText text={value} />} />;
}

function isInsideOpenDialog(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("dialog[open]") !== null;
}

function messageTime(value: string) {
  const date = new Date(value);
  const today = new Date();
  const time = date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === today.toDateString()) return time;
  const day = date.toLocaleDateString("ru-RU", { day: "numeric", month: "short", ...(date.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
  return `${day}, ${time}`;
}

function useMuteExpiry(deadline: number) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const remaining = deadline - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) return;
    const timer = window.setTimeout(() => setTick(value => value + 1), Math.min(remaining + 1, 2147483647));
    return () => window.clearTimeout(timer);
  }, [deadline, tick]);
}

function getReplySummary(reply: ReplyPreviewDTO): string {
  if (reply.unavailable) return "Исходное сообщение удалено";
  if (reply.text?.trim()) return reply.text.trim();
  if (reply.hasAttachments) return "Вложение";
  return "Сообщение";
}

function ReplyQuoteBlock({
  reply,
  onJump,
  inBubble = false,
}: {
  reply: ReplyPreviewDTO;
  onJump?: (id: string) => void;
  inBubble?: boolean;
}) {
  if (reply.unavailable) {
    return (
      <div
        className={`chat-reply-preview chat-reply-preview--unavailable${inBubble ? " chat-reply-preview--bubble" : ""}`}
        style={{
          borderLeft: "3px solid var(--aero-color-border-strong, rgba(120, 120, 140, 0.45))",
          paddingLeft: "8px",
          paddingTop: "3px",
          paddingBottom: "3px",
          marginBottom: inBubble ? "6px" : "0",
        }}
      >
        <span className="muted small">Исходное сообщение удалено</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      className={`chat-reply-preview${inBubble ? " chat-reply-preview--bubble" : ""}`}
      onClick={(event) => {
        event.stopPropagation();
        onJump?.(reply.id);
      }}
      title="Перейти к сообщению"
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        gap: "2px",
        width: "100%",
        textAlign: "left",
        cursor: "pointer",
        background: inBubble
          ? "rgba(255, 255, 255, 0.08)"
          : "var(--aero-color-surface-solid, rgba(255, 255, 255, 0.35))",
        borderTop: "none",
        borderRight: "none",
        borderBottom: "none",
        borderLeft: "3px solid var(--aero-color-accent, var(--accent, #5b8def))",
        borderRadius: "6px",
        padding: "5px 8px",
        marginBottom: inBubble ? "6px" : "0",
        color: "inherit",
      }}
    >
      <strong
        className="chat-reply-preview__author"
        style={{
          fontSize: "12px",
          lineHeight: 1.25,
          maxWidth: "100%",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {reply.senderName}
      </strong>
      <span
        className="chat-reply-preview__text"
        style={{
          fontSize: "12px",
          lineHeight: 1.3,
          opacity: 0.85,
          maxWidth: "100%",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {getReplySummary(reply)}
      </span>
    </button>
  );
}

/** On desktop, Enter sends and Shift+Enter inserts a new line. */
function Composer({
  onSend,
  busy,
  error,
  replyTarget,
  onCancelReply,
  onJumpToReply,
  onTyping,
  onStopTyping,
}: {
  onSend: (draft: MessageDraft) => Promise<unknown>;
  busy: boolean;
  error?: string | null;
  replyTarget?: ReplyPreviewDTO;
  onCancelReply?: () => void;
  onJumpToReply?: (id: string) => void;
  onTyping?: () => void;
  onStopTyping?: () => void;
}) {
  const { user } = useAuth();
  const [text, setText] = useState("");
  const [inputFont, setInputFont] = useState("");
  const [fontRevision, setFontRevision] = useState(0);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const composer = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const emojiButton = useRef<HTMLButtonElement>(null);
  const emojiId = useId();
  const [poll, setPoll] = useState<PollInput>();
  const [pollEditorOpen, setPollEditorOpen] = useState(false);
  const [tracks, setTracks] = useState<MusicTrackDTO[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const attachmentsRef = useRef<HTMLDivElement>(null);
  const attachmentsButton = useRef<HTMLButtonElement>(null);
  const attachmentsId = useId();
  const images = useImageDraft(true);
  const drop = useImageDrop(images.add, busy);
  const imageInput = useRef<HTMLInputElement>(null);
  const sending = useRef(false);

  useEffect(() => {
    if (replyTarget) field.current?.focus();
  }, [replyTarget]);

  const mobileKeyboard = usesMobileKeyboard();
  const [keyboardEnabled, setKeyboardEnabled] = useState(!mobileKeyboard);
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const input = field.current;
    const overlay = mirror.current;
    if (!input || !overlay) return;
    const sync = () => {
      const style = getComputedStyle(input);
      const scrollbar = input.offsetWidth - input.clientWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
      overlay.style.right = `${Math.max(0, scrollbar)}px`;
      overlay.style.lineHeight = style.lineHeight;
      overlay.style.letterSpacing = style.letterSpacing;
      overlay.style.wordSpacing = style.wordSpacing;
      overlay.scrollTop = input.scrollTop;
      overlay.scrollLeft = input.scrollLeft;
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(input);
    return () => observer.disconnect();
  }, [text, fontRevision]);
  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    const update = () => {
      const style = getComputedStyle(input);
      setInputFont(`${style.fontStyle} ${style.fontVariant} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(input);
    const fontsLoaded = () => { update(); setFontRevision((revision) => revision + 1); };
    document.fonts.addEventListener("loadingdone", fontsLoaded);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", fontsLoaded);
    };
  }, [user?.appearance?.font]);
  useEffect(() => {
    if (!attachmentsOpen) return;
    const closeOutside = (event: PointerEvent) => { if (!attachmentsRef.current?.contains(event.target as Node)) setAttachmentsOpen(false); };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [attachmentsOpen]);
  useEffect(() => {
    if (!emojiOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node &&
        !document.getElementById(emojiId)?.contains(event.target) &&
        !emojiButton.current?.contains(event.target)) setEmojiOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [emojiOpen, emojiId]);
  const insertEmoji = (emoji: string) => {
    const input = field.current;
    if (!input) return false;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const next = text.slice(0, start) + emoji + text.slice(end);
    if (next.length > MESSAGE_MAX_LENGTH) return false;
    setText(next);
    onTyping?.();
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(start + emoji.length, start + emoji.length);
    });
    return true;
  };
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const value = text.trim();
    if ((poll && !pollInputSchema.safeParse(poll).success) || (!value && !tracks.length && !images.images.length && !poll) || busy || images.busy || !images.ready || sending.current || pickerOpen || pollEditorOpen) return;
    sending.current = true;
    if (!mobileKeyboard) field.current?.focus({ preventScroll: true });
    onStopTyping?.();
    try {
      await onSend({
        text: value,
        tracks,
        imageIds: images.images.map((image) => image.url!),
        clientMessageId: createId(),
        poll,
        ...(replyTarget ? { replyToId: replyTarget.id, replyToPreview: replyTarget } : {}),
      });
      setText("");
      setTracks([]);
      setPoll(undefined);
      images.clear();
      onCancelReply?.();
    } catch {
      // Keep the draft available for correction or retry.
    } finally {
      sending.current = false;
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !mobileKeyboard) {
      e.preventDefault();
      void submit();
    }
  };
  return (
    <>
      <form ref={composer} className="chat-form" onSubmit={(e) => void submit(e)} {...drop.handlers} onKeyDown={(event) => {
        if (!emojiOpen) return;
        if (event.key === "Escape") {
          event.preventDefault();
          setEmojiOpen(false);
          emojiButton.current?.focus();
        }
        if (event.key === "Enter" && event.target instanceof HTMLInputElement && event.target.type === "search") event.preventDefault();
      }}>
        {error && <p className="error small">{error}</p>}
        {replyTarget && !replyTarget.unavailable && (
          <div
            className="chat-reply-bar"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              padding: "6px 10px",
              marginBottom: "6px",
              borderRadius: "8px",
              borderLeft: "3px solid var(--aero-color-accent, var(--accent, #5b8def))",
              background: "var(--aero-color-surface-solid, rgba(255, 255, 255, 0.35))",
            }}
          >
            <button
              type="button"
              className="chat-reply-bar__content"
              onClick={() => onJumpToReply?.(replyTarget.id)}
              title="Перейти к сообщению"
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                gap: "2px",
                minWidth: 0,
                flex: 1,
                padding: 0,
                border: "none",
                background: "transparent",
                color: "inherit",
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <span className="small" style={{ fontWeight: 600 }}>
                В ответ {replyTarget.senderName}
              </span>
              <span
                className="chat-reply-bar__text muted small"
                style={{
                  width: "100%",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {getReplySummary(replyTarget)}
              </span>
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              aria-label="Отменить ответ"
              onClick={onCancelReply}
              style={{ flexShrink: 0 }}
            >
              ×
            </button>
          </div>
        )}
        <LinkPreview text={text} />
        {poll && <PollAttachment value={poll} onEdit={() => setPollEditorOpen(true)} onRemove={() => setPoll(undefined)} disabled={busy} />}
        {images.images.length > 0 && <div className="image-draft">{images.images.map((image) => <div className="image-preview" key={image.id}><img src={image.preview} alt="Предпросмотр вложения" /><button type="button" className="image-remove" disabled={busy} aria-label="Удалить изображение" onClick={() => images.remove(image.id)}>×</button>{image.pending && <span role="status">{image.progress === undefined ? "Подготовка…" : `Загрузка ${image.progress}%`}</span>}{image.error && <p className="error" role="alert">{image.error} <button type="button" onClick={() => images.retry(image)}>Повторить</button></p>}</div>)}</div>}
        {images.error && <p className="error" role="alert">{images.error}</p>}
        {tracks.length > 0 && <div className="chat-draft-tracks" aria-label="Выбранная музыка">
          {tracks.map((track) => <div className="chat-draft-track" key={track.id}>
            <span>{track.title} — {track.artist}</span>
            <button type="button" className="btn btn-ghost" disabled={busy} aria-label={`Убрать ${track.title}`} onClick={() => setTracks((current) => current.filter((item) => item.id !== track.id))}>×</button>
          </div>)}
        </div>}
        <div className="chat-form-row">
          <div className="image-drop-field">
            {text && <div ref={mirror} className="chat-form__mirror" aria-hidden="true"><EmojiText key={fontRevision} text={text} measureFont={inputFont} />{"\n"}</div>}
            <textarea
              ref={field}
              data-route-focus=""
              readOnly={busy && !mobileKeyboard}
              inputMode={keyboardEnabled ? "text" : "none"}
              onClick={(event) => {
                if (keyboardEnabled || busy) return;
                const input = event.currentTarget;
                const start = input.selectionStart;
                const end = input.selectionEnd;
                input.inputMode = "text";
                setKeyboardEnabled(true);
                // Some mobile keyboards read inputmode only when focus is established.
                input.blur();
                input.focus({ preventScroll: true });
                input.setSelectionRange(start, end);
              }}
              value={text}
              onChange={(e) => {
                if (busy || sending.current) return;
                setText(e.target.value);
                if (e.target.value) onTyping?.();
              }}
              onKeyDown={onKey}
              onPaste={(event) => {
                if (busy || sending.current) return;
                const files = Array.from(event.clipboardData.items)
                  .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
                  .map((item) => item.getAsFile()).filter((file): file is File => Boolean(file));
                if (!files.length) return;
                if (!event.clipboardData.getData("text/plain")) event.preventDefault();
                images.add(files);
              }}
              onScroll={(event) => {
                if (mirror.current) {
                  mirror.current.scrollTop = event.currentTarget.scrollTop;
                  mirror.current.scrollLeft = event.currentTarget.scrollLeft;
                }
              }}
              className={text ? "chat-form__text--mirrored" : undefined}
              placeholder="Сообщение…"
              rows={1}
              maxLength={MESSAGE_MAX_LENGTH}
              aria-label="Сообщение"
              enterKeyHint="enter"
            />
            {drop.dragging && <ImageDropHint />}
            <input ref={imageInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; if (files.length) images.add(files); }} />
            <div className="chat-form__tools">
              <button ref={emojiButton} type="button" className="chat-form__tool chat-emoji-toggle" disabled={busy} aria-label="Выбрать эмодзи" title="Выбрать эмодзи" aria-expanded={emojiOpen} aria-controls={emojiOpen ? emojiId : undefined} onClick={() => {
                setAttachmentsOpen(false);
                setEmojiOpen((open) => !open);
              }}>
                {/* Google Material Icons: sentiment_satisfied_alt, Apache-2.0. */}
                <EmojiIcon />
              </button>
              <div ref={attachmentsRef} className="chat-attachments" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setAttachmentsOpen(false); }} onKeyDown={(event) => { if (event.key === "Escape" && attachmentsOpen) { event.preventDefault(); event.stopPropagation(); setAttachmentsOpen(false); attachmentsButton.current?.focus(); } }}>
                <button ref={attachmentsButton} type="button" className="chat-form__tool chat-attachments__toggle" disabled={busy} aria-label="Вложения" aria-expanded={attachmentsOpen} aria-controls={attachmentsOpen ? attachmentsId : undefined} title="Вложения" onClick={() => { setEmojiOpen(false); setAttachmentsOpen((open) => !open); }}>
                  {/* Google Material Icons: attach_file, Apache-2.0. */}
                  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M16.5 6v11.5c0 2.21-1.79 4-4 4s-4-1.79-4-4V5a2.5 2.5 0 0 1 5 0v10.5c0 .55-.45 1-1 1s-1-.45-1-1V6H10v9.5a2.5 2.5 0 0 0 5 0V5c0-2.21-1.79-4-4-4S7 2.79 7 5v12.5c0 3.04 2.46 5.5 5.5 5.5s5.5-2.46 5.5-5.5V6h-1.5z" /></svg>
                </button>
                {attachmentsOpen && <div id={attachmentsId} className="chat-attachments__menu" role="group" aria-label="Выберите вложение">
                  <button type="button" disabled={busy || images.images.length >= 10} onClick={() => { setAttachmentsOpen(false); imageInput.current?.click(); }}><Icon name="image" size={18} /> Фото</button>
                  <button type="button" disabled={busy} onClick={() => { setAttachmentsOpen(false); setPickerOpen(true); }}><Icon name="music" size={18} /> Музыка</button>
                  <button type="button" disabled={busy} aria-haspopup="dialog" onClick={() => { attachmentsButton.current?.focus(); setAttachmentsOpen(false); setPollEditorOpen(true); }}><Icon name="chart" size={18} /> Опрос</button>
                </div>}
              </div>
            </div>
          </div>
          <SendButton disabled={busy || images.busy || !images.ready || (poll && !pollInputSchema.safeParse(poll).success) || (!text.trim() && !tracks.length && !images.images.length && !poll)}
            onPointerDown={(event) => {
              if (mobileKeyboard && document.activeElement === field.current) event.preventDefault();
            }} />
        </div>
        {text.length > MESSAGE_MAX_LENGTH - 200 && (
          <span className="muted small">
            {text.length}/{MESSAGE_MAX_LENGTH}
          </span>
        )}
        {emojiOpen && user && <Suspense fallback={<EmojiPickerLoading id={emojiId} onClose={() => { setEmojiOpen(false); emojiButton.current?.focus(); }} />}>
          <EmojiPicker id={emojiId} userId={user.id} onSelect={insertEmoji} onClose={() => { setEmojiOpen(false); emojiButton.current?.focus(); }} />
        </Suspense>}
      </form>
      {pickerOpen && <MusicAttachmentPicker selected={tracks} onChange={setTracks} onClose={() => setPickerOpen(false)} />}
      {pollEditorOpen && <PollEditor initial={poll} onSave={(value) => { setPoll(value); setPollEditorOpen(false); }} onClose={() => setPollEditorOpen(false)} />}
    </>
  );
}
function ForwardDialog({
  message,
  currentConversationId,
  forwardMeta,
  onClose,
}: {
  message: MessageDTO;
  currentConversationId: string;
  forwardMeta?: { name: string; username?: string };
  onClose: () => void;
}) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: conversations = [] } = useConversations();
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const buildForwardedFrom = (): ForwardedFromDTO => {
    const rawUsername =
      forwardMeta?.username ??
      (message.senderId === user?.id ? user?.username : undefined) ??
      "";
    const cleanUsername = rawUsername.replace(/[^a-zA-Z0-9_]/g, "") || "user";

    return {
      userId: message.senderId,
      username: cleanUsername,
    };
  };

  const buildForwardLabel = (): string => {
    if (forwardMeta?.name) {
      return forwardMeta.username ? `${forwardMeta.name} (@${forwardMeta.username})` : forwardMeta.name;
    }
    return message.senderId === user?.id
      ? (user ? displayNameOf(user) : "Вы")
      : "Пользователь";
  };

  const handleForward = async (targetConversationId: string) => {
    if (sendingTo) return;
    const preview = message.repost;
    if (preview?.kind === "unavailable" || (message.hasRepost && !preview)) {
      setError("Репост недоступен для пересылки");
      return;
    }
    setSendingTo(targetConversationId);
    setError(null);
    try {
      const created = (await api(`/messages/${targetConversationId}`, {
        method: "POST",
        body: {
          text: message.text,
          musicTrackIds: (message.musicAttachments ?? []).map((t) => t.id),
          imageIds: message.imageIds ?? [],
          forwardMessageId: message.id,
          repost: preview && {
            post: preview.postId,
            ...(preview.kind === "comment" ? { comment: preview.commentId } : {}),
          },
          clientMessageId: createId(),
          forwardedFrom: buildForwardedFrom(),
        },
      })) as { id?: string } | undefined;

      if (created?.id) {
        const label = buildForwardLabel();
        try {
          const storageKey = `bubble_forward_map_${targetConversationId}`;
          const raw = localStorage.getItem(storageKey);
          const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
          map[created.id] = label;
          localStorage.setItem(storageKey, JSON.stringify(map));
        } catch {
          // ignore storage errors
        }
      }
      await refreshMessageQueries(qc, targetConversationId);
      onClose();
      if (targetConversationId !== currentConversationId) {
        navigate(`/messages/${targetConversationId}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось переслать сообщение");
    } finally {
      setSendingTo(null);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Переслать сообщение" onClick={onClose}>
      <div
        className="card chat-forward-modal"
        style={{
          width: "min(420px, 92vw)",
          padding: "14px",
          borderRadius: "14px",
          border: "1px solid var(--aero-color-border-strong, rgba(255, 255, 255, 0.45))",
          backgroundColor: "var(--aero-color-surface-solid, rgba(248, 244, 252, 0.92))",
          backgroundImage: "var(--aero-gradient-panel, none)",
          boxShadow: "0 14px 32px rgba(24, 18, 42, 0.22)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="chat-forward-modal__head"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: "10px",
            paddingBottom: "8px",
            borderBottom: "1px solid rgba(120, 110, 145, 0.16)",
          }}
        >
          <strong style={{ fontSize: "15px" }}>Переслать сообщение</strong>
          <button
            type="button"
            className="btn btn-ghost"
            aria-label="Закрыть"
            onClick={onClose}
            style={{
              width: "28px",
              height: "28px",
              padding: 0,
              borderRadius: "8px",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: "18px",
              lineHeight: 1,
            }}
          >
            ×
          </button>
        </div>
        {error && <p className="error small">{error}</p>}
        <div
          className="chat-forward-modal__list"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            maxHeight: "320px",
            overflowY: "auto",
          }}
        >
          {conversations.length === 0 && <p className="muted center">Нет доступных переписок</p>}
          {conversations.map((c) => {
            const isHovered = hoveredId === c.id;
            const isSending = sendingTo === c.id;
            return (
              <button
                key={c.id}
                type="button"
                className="convo"
                disabled={Boolean(sendingTo)}
                onMouseEnter={() => setHoveredId(c.id)}
                onMouseLeave={() => setHoveredId(null)}
                onClick={() => void handleForward(c.id)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  width: "100%",
                  padding: "8px 10px",
                  borderRadius: "10px",
                  border: isHovered
                    ? "1px solid var(--aero-color-hover-border, rgba(110, 125, 215, 0.45))"
                    : "1px solid rgba(120, 110, 145, 0.14)",
                  backgroundColor: isHovered
                    ? "rgba(255, 255, 255, 0.65)"
                    : "rgba(255, 255, 255, 0.32)",
                  backgroundImage: isHovered
                    ? "var(--aero-gradient-button-hover, linear-gradient(180deg, rgba(255,255,255,0.7) 0%, rgba(255,255,255,0.2) 100%))"
                    : "none",
                  cursor: sendingTo ? "default" : "pointer",
                  textAlign: "left",
                  transition: "background-color 0.15s ease, border-color 0.15s ease",
                }}
              >
                <Avatar username={c.other.username} displayName={c.other.displayName} url={c.other.avatarUrl} frame={c.other.avatarFrame} />
                <span className="convo-main" style={{ flex: 1, minWidth: 0 }}>
                  <strong style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {displayNameOf(c.other)}
                  </strong>
                </span>
                <span
                  className="muted small"
                  style={{
                    fontSize: "12px",
                    opacity: isHovered || isSending ? 0.95 : 0.65,
                    flexShrink: 0,
                  }}
                >
                  {isSending ? "Отправка…" : "Переслать"}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
function Thread({ id }: { id: string }) {
  const { user, isCurrentAccount } = useAuth();
  const thread = useThread(id);
  const send = useSendMessage(id);
  const markRead = useMarkRead(id);
  const change = useChangeMessage(id);
  const queryClient = useQueryClient();
  useMuteExpiry(Date.parse(thread.data?.pages[0]?.conversation?.mutedUntil ?? ""));

  const [mutePending, setMutePending] = useState(false);
  const [muteError, setMuteError] = useState<string>();
  const setMute = async (mutedUntil: string | null) => {
    if (mutePending || !user) return;
    const generation = sessionGeneration();
    const account = user.id;
    const current = () => isCurrentAccount(account) && sessionGeneration() === generation;
    setMutePending(true);
    setMuteError(undefined);
    try {
      await api(`/messages/${id}/mute`, {
        method: "PATCH",
        body: { mutedUntil },
      });
      if (!current()) return;
      await Promise.all([
        queryClient.cancelQueries({ queryKey: ["conversations"] }),
        queryClient.cancelQueries({ queryKey: ["thread", id], exact: true }),
      ]);
      if (!current()) return;
      updateLatestThreadPage(queryClient, id, page => page.conversation
        ? { ...page, conversation: { ...page.conversation, mutedUntil } }
        : page);
      queryClient.setQueryData<ConversationDTO[]>(["conversations"], list => list?.map(conversation =>
        conversation.id === id ? { ...conversation, mutedUntil } : conversation));
      void refreshMessageQueries(queryClient, id);
    } catch (error) {
      if (current()) setMuteError(error instanceof Error ? error.message : "Не удалось изменить уведомления");
    } finally {
      if (current()) setMutePending(false);
    }
  };
  const [editing, setEditing] = useState<{ id: string; text: string }>();
  const [replyTarget, setReplyTarget] = useState<ReplyPreviewDTO>();
  const [forwardingMessage, setForwardingMessage] = useState<MessageDTO>();
  const bindMuteItem = (idx: number) => ({
    style: getMuteItemStyle(idx),
    onMouseEnter: () => setHoveredMuteIdx(idx),
    onMouseLeave: () => {
      setHoveredMuteIdx(null);
    }
  });
  const [muteMenuOpen, setMuteMenuOpen] = useState(false);
  const getMuteItemStyle = (idx: number): React.CSSProperties => {
    const isHovered = hoveredMuteIdx === idx;

    return {
      display: "flex",
      alignItems: "center",
      gap: "8px",
      width: "100%",
      padding: "8px 10px",
      borderRadius: "var(--aero-radius-control, 6px)",
      color: "var(--aero-color-text, inherit)",
      textAlign: "left",
      cursor: "pointer",
      border: isHovered
        ? "var(--aero-border-width, 1px) solid var(--aero-color-hover-border, rgba(0, 0, 0, 0.35))"
        : "var(--aero-border-width, 1px) solid transparent",
      backgroundColor: isHovered ? "var(--aero-color-surface-solid, transparent)" : "transparent",
      backgroundImage: isHovered
        ? "var(--aero-gradient-button-hover, linear-gradient(180deg, rgba(255,255,255,0.65) 0%, rgba(255,255,255,0.15) 48%, rgba(0,0,0,0.06) 52%, rgba(255,255,255,0.35) 100%))"
        : "none",
      boxShadow: isHovered
        ? "var(--aero-shadow-inset-geometry, inset 0 1px 0) var(--aero-color-highlight-solid, rgba(255, 255, 255, 0.8))"
        : "none",
    };
  };
  const [hoveredMuteIdx, setHoveredMuteIdx] = useState<number | null>(null);
  const muteMenuRef = useRef<HTMLDivElement>(null);
  const [messageMenu, setMessageMenu] = useState<{ message: MessageDTO; x: number; y: number; alignRight?: boolean }>();
  const longPress = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number }>();
  const longPressOpened = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const cancelLongPress = () => { if (longPress.current) clearTimeout(longPress.current.timer); longPress.current = undefined; };
  useEffect(() => () => cancelLongPress(), []);

  useEffect(() => {
    setReplyTarget(undefined);
    setForwardingMessage(undefined);
    setMessageMenu(undefined);
  }, [id]);

  // Live: join this conversation's room for typing and online status.
  useEffect(() => {
    if (!muteMenuOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (muteMenuRef.current && !muteMenuRef.current.contains(event.target as Node)) {
        setMuteMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);

    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [muteMenuOpen]);
  const latest = thread.data?.pages[0];
  const denial = latest?.conversation?.interactionDenied;
  const blocked = Boolean(denial);
  useEffect(() => { if (blocked) { setEditing(undefined); setMessageMenu(undefined); } }, [blocked]);
  useEffect(() => { if (!blocked) return joinConversation(id); }, [id, blocked]);
  const otherId = latest?.conversation?.other.id;
  const typing = useRealtime((s) => s.typing[id] === true) && !denial;
  const online = useRealtime((s) => otherId ? s.presence[otherId] : undefined) ?? latest?.conversation?.other.online ?? false;

  const messages = useMemo(() => {
    const seen = new Set<string>();
    return [...(thread.data?.pages ?? [])].reverse().flatMap((page) => page.items)
      .filter((m) => !seen.has(m.id) && seen.add(m.id));
  }, [thread.data]);

  const senderNames = useMemo(() => {
    const map = new Map<string, string>();
    if (user) map.set(user.id, displayNameOf(user));
    const other = latest?.conversation?.other;
    if (other) map.set(other.id, displayNameOf(other));
    return map;
  }, [user, latest?.conversation?.other]);

  const messagesById = useMemo(() => {
    const map = new Map<string, MessageDTO>();
    for (const m of messages) map.set(m.id, m);
    return map;
  }, [messages]);

  const jumpToMessage = (targetId: string) => {
    const el = document.getElementById(`message-${targetId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("message-highlight");
    window.setTimeout(() => el.classList.remove("message-highlight"), 1200);
  };

  const toReplyPreview = (m: MessageDTO): ReplyPreviewDTO => ({
    id: m.id,
    unavailable: false,
    senderId: m.senderId,
    senderName: senderNames.get(m.senderId) ?? "Пользователь",
    text: m.text || (m.poll ? `Опрос: ${m.poll.question}` : ""),
    hasAttachments: Boolean(m.imageIds?.length || m.musicAttachments?.length || m.hasRepost || m.poll),
  });

  const replyCacheKey = `bubble_reply_map_${id}`;

  const readReplyCache = (): Record<string, ReplyPreviewDTO> => {
    try {
      const raw = localStorage.getItem(replyCacheKey);
      return raw ? (JSON.parse(raw) as Record<string, ReplyPreviewDTO>) : {};
    } catch {
      return {};
    }
  };

  const saveReplyCache = (messageId: string, preview: ReplyPreviewDTO) => {
    if (!messageId || messageId.startsWith(PENDING_PREFIX)) return;
    try {
      const current = readReplyCache();
      current[messageId] = preview;
      localStorage.setItem(replyCacheKey, JSON.stringify(current));
    } catch {
      // ignore storage errors
    }
  };

  const resolveMessageReply = (m: MessageDTO): ReplyPreviewDTO | undefined => {
    if (m.replyTo) return m.replyTo;
    const cached = readReplyCache()[m.id];
    if (cached) return cached;
    const rawReplyId = (m as MessageDTO & { replyToId?: string }).replyToId;
    if (!rawReplyId) return undefined;
    const source = messagesById.get(rawReplyId);
    if (!source) {
      return {
        id: rawReplyId,
        unavailable: false,
        senderId: "",
        senderName: "Сообщение",
        text: "",
        hasAttachments: false,
      };
    }
    return toReplyPreview(source);
  };

  // Stay at the bottom for new messages, unless the person scrolled up to read.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (stick.current && list) list.scrollTop = list.scrollHeight;
  }, [messages.length, typing]);

  // A message from the other person arrived while this conversation is open and visible: mark
  // it read (the first load is already marked read by the server).
  const lastMessage = messages[messages.length - 1];
  const lastFromOther =
    Boolean(lastMessage) &&
    lastMessage!.senderId !== user?.id &&
    !lastMessage!.id.startsWith(PENDING_PREFIX);
  const markedRef = useRef<string | null>(null);
  useEffect(() => {
    if (thread.isSuccess && markedRef.current === null) markedRef.current = lastMessage?.id ?? "";
  }, [thread.isSuccess, lastMessage?.id]);
  useEffect(() => {
    const mark = () => {
      if (!lastFromOther || !lastMessage || markedRef.current === lastMessage.id) return;
      if (document.visibilityState !== "visible") return;
      markedRef.current = lastMessage.id;
      markRead.mutate();
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
    // markRead is stable enough for this purpose; the message id is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMessage?.id, lastFromOther]);

  const sentMessages = messages.filter(m => m.senderId === user?.id && !m.id.startsWith(PENDING_PREFIX));
  const unreadByOther = latest?.conversation?.unreadByOther ?? (latest?.conversation?.seenByOther ? 0 : sentMessages.length);
  const readIds = new Set(sentMessages.slice(0, Math.max(0, sentMessages.length - unreadByOther)).map(m => m.id));

  const onScroll = () => {
    const el = listRef.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const showOlder = async () => {
    if (!thread.hasNextPage || thread.isFetching) return;
    stick.current = false;
    await thread.fetchNextPage();
  };

  if (thread.isLoading) return <ThreadSkeleton />;
  if (!latest)
    return <p className="error center">Переписка не найдена.</p>;
  const other = latest.conversation?.other;
  const notificationsMuted = isConversationMuted(latest.conversation?.mutedUntil);
  return (
    <>
      <div className="chat-head">
        <Link to="/messages" className="icon-btn chat-back" aria-label="К списку переписок">
          ←
        </Link>
        {other && (
          <Link to={`/u/${other.username}`} className="person">
            <Avatar username={other.username} displayName={other.displayName} url={other.avatarUrl} frame={other.avatarFrame} online={online} />
            <span className="person-text">
              <strong>
                {displayNameOf(other)}<BadgeIcon badge={other.nicknameBadge} /> <PlusBadge plus={other.plus} />
              </strong>
              {typing ? (
                <span className="chat-status typing-label">печатает...</span>
              ) : null}
            </span>
          </Link>
        )}
        <button
          type="button"
          className="icon-btn"
          style={{ marginLeft: "auto", cursor: "pointer", display: "flex", alignItems: "center" }}
          onClick={() => setMuteMenuOpen(!muteMenuOpen)}
          title="Настройки уведомлений"
          disabled={mutePending}
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" height="20px" width="20px" fill="currentColor">
            <path d="M14.08,19.49V18.44q2.08-0.73 3.35-2.5t1.27-3.97T17.42,8.01t-3.35-2.5V4.46q2.48,0.8 4.05,2.86t1.57,4.66t-1.57,4.66t-4.05,2.86ZM4.31,14V10H7.73l3.58-3.58V17.58L7.73,14H4.31Zm9.77,1.31V8.64q0.85,0.55 1.29,1.45T15.81,12t-0.45,1.88t-1.28,1.43ZM10.31,8.85L8.16,11H5.31v2H8.16l2.15,2.15V8.85ZM7.81,12Z" />
          </svg>
        </button>
      </div>
      {muteMenuOpen && (
        <div
          ref={muteMenuRef}
          style={{
            position: "absolute",
            right: "10px",
            top: "50px",
            zIndex: 100,
            minWidth: "240px",
            padding: "6px",
            borderRadius: "8px",
            border: "1px solid var(--aero-color-border-strong, rgba(0, 0, 0, 0.2))",
            backgroundColor: "var(--aero-color-surface-solid, #f7ece8)",
            backgroundImage: "var(--aero-gradient-panel, none)",
            boxShadow: "0 8px 20px rgba(0, 0, 0, 0.25)",
            display: "flex",
            flexDirection: "column",
            gap: "4px",
          }}
        >
          <button
            type="button"
            {...bindMuteItem(0)}
            onClick={() => {
              setMute(new Date(Date.now() + 60 * 60 * 1000).toISOString());
              setMuteMenuOpen(false);
            }}
          >
            Выключить на 1 час
          </button>

          <button
            type="button"
            {...bindMuteItem(1)}
            onClick={() => {
              setMute(new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString());
              setMuteMenuOpen(false);
            }}
          >
            Выключить на 1 день
          </button>

          <button
            type="button"
            {...bindMuteItem(2)}
            onClick={() => {
              setMute("9999-12-31T23:59:59.000Z");
              setMuteMenuOpen(false);
            }}
          >
            Выключить навсегда
          </button>

          {notificationsMuted && (
            <button
              type="button"
              {...bindMuteItem(3)}
              onClick={() => {
                setMute(null);
                setMuteMenuOpen(false);
              }}
            >
              Включить уведомления
            </button>
          )}
        </div>
      )}
      {muteError && <p className="error small" role="alert">{muteError}</p>}
      <div className="chat-messages" ref={listRef} onScroll={onScroll}>
        {thread.hasNextPage && (
          <button
            className="link-btn center"
            onClick={() => void showOlder()}
            disabled={thread.isFetching}
          >
            {thread.isFetchingNextPage ? "Загрузка…" : "Загрузить предыдущие сообщения"}
          </button>
        )}
        {(change.error || thread.isFetchNextPageError) && <p role="alert" className="error">{(change.error ?? thread.error)?.message}</p>}
        {messages.length === 0 && <p className="muted center">Сообщений пока нет. Поздоровайтесь!</p>}
        {messages.map((m) => {
          const mine = m.senderId === user?.id;
          const pending = m.id.startsWith(PENDING_PREFIX);
          const draft = editing?.id === m.id ? editing : undefined;
          const canOpenMenu = !pending && !draft && !denial;
          const replyPreview = resolveMessageReply(m);
          const hasRichContent = Boolean(m.hasRepost || m.poll || m.musicAttachments?.length || m.imageIds?.length || splitLinks(m.text).some((part) => part.href));
          const textOnly = Boolean(m.text && !hasRichContent && !replyPreview && !m.forwardedFrom && !draft);

          return (
            <div
              key={m.id}
              id={`message-${m.id}`}
              tabIndex={canOpenMenu ? 0 : -1}
              className={`bubble-row${mine ? " mine" : ""}${pending ? " pending" : ""}`}
              onKeyDown={(event) => {
                if (!canOpenMenu || isInsideOpenDialog(event.target) || !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                setMessageMenu({ message: m, x: rect.right, y: rect.top });
              }}
            >
              <div className={`bubble${hasRichContent ? " bubble--music" : ""}${canOpenMenu ? " bubble--with-menu" : ""}${textOnly ? " bubble--text-only" : ""}`}
                onContextMenu={(event) => {
                  // Dialogs rendered inside the message keep their own context-menu behavior.
                  if (!canOpenMenu || isInsideOpenDialog(event.target)) return;
                  event.preventDefault();
                  cancelLongPress();
                  const rect = event.currentTarget.getBoundingClientRect();
                  setMessageMenu({ message: m, x: event.clientX || rect.right, y: event.clientY || rect.top });
                }}
                onPointerDown={(event) => {
                  if (!canOpenMenu || isInsideOpenDialog(event.target) || event.pointerType !== "touch" || !event.isPrimary) return;
                  cancelLongPress();
                  longPressOpened.current = false;
                  const { clientX: x, clientY: y } = event;
                  longPress.current = { x, y, timer: setTimeout(() => { longPress.current = undefined; longPressOpened.current = true; setMessageMenu({ message: m, x, y }); }, 550) };
                }}
                onPointerMove={(event) => { const start = longPress.current; if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) cancelLongPress(); }}
                onPointerUp={cancelLongPress}
                onPointerCancel={cancelLongPress}
                onClickCapture={(event) => { if (longPressOpened.current) { event.preventDefault(); event.stopPropagation(); longPressOpened.current = false; } }}
              >
                {canOpenMenu && (
                  <button
                    type="button"
                    className="bubble-menu-button"
                    title="Действия с сообщением"
                    aria-label="Действия с сообщением"
                    aria-haspopup="menu"
                    aria-expanded={messageMenu?.message.id === m.id}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                      cancelLongPress();
                      longPressOpened.current = false;
                    }}
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      setMessageMenu(current => current?.message.id === m.id ? undefined : { message: m, x: rect.right, y: rect.bottom, alignRight: true });
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
                      <circle cx="6" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="18" cy="12" r="2" />
                    </svg>
                  </button>
                )}
                {(() => {
                  const rawCache = localStorage.getItem(`bubble_forward_map_${id}`);
                  const cached = rawCache
                    ? (JSON.parse(rawCache) as Record<string, { name?: string; username?: string } | string>)[m.id]
                    : undefined;
                  const fromObj = m.forwardedFrom ?? (typeof cached === "object" && cached ? cached : undefined);
                  const rawLabel = fromObj?.username ?? (typeof cached === "string" ? cached : "");
                  const nickname = rawLabel.match(/\(@([^)]*)\)\s*$/)?.[1] ?? rawLabel;
                  const cleanNick = nickname
                    .replace(/^@+/, "")
                    .trim();

                  if (!cleanNick) return null;

                  return (
                    <Link
                      to={`/u/${encodeURIComponent(cleanNick)}`}
                      className="chat-forwarded-label small"
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        display: "block",
                        background: "none",
                        border: "none",
                        padding: 0,
                        cursor: "pointer",
                        color: "rgba(255, 255, 255, 0.78)",
                        fontWeight: 500,
                        marginBottom: "4px",
                        textAlign: "left",
                      }}
                    >
                      Переслано от {cleanNick}
                    </Link>
                  );
                })()}
                {replyPreview && <ReplyQuoteBlock reply={replyPreview} onJump={jumpToMessage} inBubble />}
                {draft ? <form className="chat-edit" onSubmit={(event) => {
                  event.preventDefault();
                  if (change.isPending) return;
                  change.mutate({ messageId: draft.id, text: draft.text }, { onSuccess: () => setEditing(undefined) });
                }}>
                  <textarea value={draft.text} maxLength={MESSAGE_MAX_LENGTH} aria-label="Текст сообщения" autoFocus onChange={(event) => setEditing({ id: m.id, text: event.target.value })} />
                  <div className="chat-message-actions">
                    <button className="btn" disabled={change.isPending || (!draft.text.trim() && !m.imageIds?.length && !m.musicAttachments?.length && !m.hasRepost && !m.poll)}>Сохранить</button>
                    <button className="btn btn-ghost chat-edit__cancel" type="button" disabled={change.isPending} onClick={() => { change.reset(); setEditing(undefined); }}>Отмена</button>
                  </div>
                </form> : m.text && <><span><MessageText text={m.text} /></span><LinkPreview text={m.text} /></>}
                {(m.imageIds?.length ?? 0) > 0 && <MessageImages ids={m.imageIds!} />}
                {(m.musicAttachments?.length ?? 0) > 0 && <MusicAttachments attachments={m.musicAttachments!} source={`message:${m.senderId}:${m.clientMessageId ?? m.id}`} />}
                {m.repost && <RepostCard preview={m.repost} source={`message-repost:${m.id}`} />}
                {m.poll && <PollCard poll={m.poll} target={{ kind: "message", id: m.id, conversationId: id }} disabled={pending} denial={denial} />}
                {m.hasRepost && !m.repost && <p className="muted">Загрузка репоста…</p>}
                <time
                  className="bubble-time"
                  dateTime={m.createdAt}
                  title={new Date(m.createdAt).toLocaleString("ru-RU")}
                >
                  {pending ? "Отправка…" : `${messageTime(m.createdAt)}${m.editedAt ? " · изменено" : ""}`}
                  {mine && !pending && <span className="bubble-receipt" role="img" aria-label={readIds.has(m.id) ? "Прочитано" : "Отправлено"} title={readIds.has(m.id) ? "Прочитано" : "Отправлено"}>
                    <svg width="16" height="14" viewBox="0 0 20 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m2 8 4 4 9-9" />
                      {readIds.has(m.id) && <path d="m10 11 1 1 8-9" />}
                    </svg>
                  </span>}
                </time>
              </div>
            </div>
          );
        })}
        {typing && (
          <div className="bubble-row" aria-live="polite">
            <div className="bubble typing-bubble" aria-label="Печатает">
              <i />
              <i />
              <i />
            </div>
          </div>
        )}
      </div>

      {messageMenu && !denial && (
        <MessageContextMenu
          key={`${messageMenu.message.id}:${messageMenu.x}:${messageMenu.y}`}
          x={messageMenu.x}
          y={messageMenu.y}
          alignRight={messageMenu.alignRight}
          busy={change.isPending}
          canModify={messageMenu.message.senderId === user?.id}
          onReply={() => {
            setReplyTarget(toReplyPreview(messageMenu.message));
            setMessageMenu(undefined);
          }}
          onForward={messageMenu.message.poll ? undefined : () => {
            setForwardingMessage(messageMenu.message);
            setMessageMenu(undefined);
          }}
          onEdit={() => {
            change.reset();
            setEditing({ id: messageMenu.message.id, text: messageMenu.message.text });
            setMessageMenu(undefined);
          }}
          onDelete={() => {
            const messageId = messageMenu.message.id;
            setMessageMenu(undefined);
            if (window.confirm("Удалить сообщение у обоих участников?")) change.mutate({ messageId });
          }}
          onClose={() => setMessageMenu(undefined)}
        />
      )}

      {forwardingMessage && !denial && (
        <ForwardDialog
          message={forwardingMessage}
          currentConversationId={id}
          forwardMeta={{
            name:
              forwardingMessage.senderId === user?.id
                ? (user ? displayNameOf(user) : "Вы")
                : (other ? displayNameOf(other) : "Пользователь"),
            username:
              forwardingMessage.senderId === user?.id
                ? user?.username
                : other?.username,
          }}
          onClose={() => setForwardingMessage(undefined)}
        />
      )}

      {denial ? <div className="chat-form"><button className="btn btn-ghost" type="button" onClick={() => showInteractionDenial(denial)}>{interactionText(denial)}</button></div> : <Composer
        busy={send.isPending}
        error={send.isError ? send.error.message : null}
        replyTarget={replyTarget}
        onCancelReply={() => setReplyTarget(undefined)}
        onJumpToReply={jumpToMessage}
        onTyping={() => noteTyping(id)}
        onStopTyping={() => stopTyping(id)}
        onSend={async (draft) => {
          stick.current = true;
          const saved = (await send.mutateAsync(draft)) as MessageDTO | undefined;
          if (draft.replyToPreview && saved?.id) {
            saveReplyCache(saved.id, draft.replyToPreview);
          }
          return saved;
        }}
      />}
    </>
  );
}

/** First message to someone you have no conversation with yet (from "Message" on a profile). */
function NewChat({ username }: { username: string }) {
  const navigate = useNavigate();
  const start = useStartChat(username);
  const { data: recipient } = useProfile(username);
  const name = recipient ? displayNameOf(recipient) : "";
  return (
    <>
      <div className="chat-head">
        <Link to="/messages" className="icon-btn chat-back" aria-label="К списку переписок">
          ←
        </Link>
        {recipient && <Avatar username={recipient.username} displayName={recipient.displayName}
          url={recipient.avatarUrl} frame={recipient.avatarFrame} size={36} trackOnline online={recipient.online} />}
        <strong>{name ? `Новое сообщение для ${name}` : "Новое сообщение"}</strong>
      </div>
      <div className="chat-messages">
        <p className="muted center">{name && `Поздоровайтесь с ${name}. `} Соблюдайте правила общения: пользователи могут пожаловаться на нарушения.</p>
      </div>
      {recipient?.interactionDenied ? <div className="chat-form"><button className="btn btn-ghost" type="button" onClick={() => showInteractionDenial(recipient.interactionDenied!)}>{interactionText(recipient.interactionDenied)}</button></div> : <Composer
        busy={start.isPending}
        error={start.isError ? start.error.message : null}
        onSend={async (draft) => {
          const res = await start.mutateAsync(draft);
          navigate(`/messages/${res.conversationId}`, { replace: true });
        }}
      />}
    </>
  );
}

export default function MessagesPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const to = params.get("to");
  const { user } = useAuth();
  const navigate = useNavigate();
  const conversations = useConversations();
  const list = conversations.data ?? [];
  useMuteExpiry(list.reduce((nearest, conversation) => {
    const deadline = Date.parse(conversation.mutedUntil ?? "");
    return deadline > Date.now() ? Math.min(nearest, deadline) : nearest;
  }, Infinity));
  const activeOtherId = list.find((conversation) => conversation.id === id)?.other.id;
  const activePresence = useRealtime((state) => activeOtherId ? state.presence[activeOtherId] : undefined);

  // "Message @someone" from a profile: reuse the existing conversation when there is one.
  useEffect(() => {
    if (!to || !conversations.data) return;
    const existing = conversations.data.find(
      (c) => c.other.username.toLowerCase() === to.toLowerCase(),
    );
    if (existing) navigate(`/messages/${existing.id}`, { replace: true });
  }, [to, conversations.data, navigate]);

  const showThread = Boolean(id) || Boolean(to);
  const threadRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const thread = threadRef.current;
    const viewport = window.visualViewport;
    if (!showThread || !thread || !viewport || !usesMobileKeyboard()) return;
    const resizeThread = () => {
      if (viewport.scale > 1.05 || window.innerHeight - viewport.height < 80) {
        thread.style.removeProperty("--chat-visible-height");
        return;
      }
      const bottom = viewport.offsetTop + viewport.height;
      const height = Math.max(0, bottom - thread.getBoundingClientRect().top - 12);
      thread.style.setProperty("--chat-visible-height", `${height}px`);
    };
    resizeThread();
    viewport.addEventListener("resize", resizeThread);
    viewport.addEventListener("scroll", resizeThread);
    return () => {
      viewport.removeEventListener("resize", resizeThread);
      viewport.removeEventListener("scroll", resizeThread);
      thread.style.removeProperty("--chat-visible-height");
    };
  }, [showThread]);

  return (
    <div className={`chat${showThread ? " chat-open" : ""}`}>
      <section className="card chat-list" aria-label="Переписки">
        <h1 className="chat-title">Сообщения</h1>
        {conversations.isLoading && <RowsSkeleton count={6} />}
        {conversations.isError && <p className="error center">Не удалось загрузить сообщения.</p>}
        {conversations.data && list.length === 0 && (
          <p className="muted center">
            Переписок пока нет. Откройте профиль пользователя и нажмите <strong>Сообщение</strong>.
          </p>
        )}
        {list.map((c) => (
          <Link
            key={c.id}
            to={`/messages/${c.id}`}
            className={`convo${c.id === id ? " active" : ""}${c.unread > 0 ? " unread" : ""}`}
          >
            <Avatar username={c.other.username} displayName={c.other.displayName} url={c.other.avatarUrl} frame={c.other.avatarFrame}
              trackOnline online={(c.id === id ? activePresence : undefined) ?? c.other.online} />
            <span className="convo-main" style={{ minWidth: 0, flex: 1 }}>
              <span className="convo-top" style={{ minWidth: 0, width: "100%" }}>
                <strong
                  style={{
                    minWidth: 0,
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {displayNameOf(c.other)}
                  </span>
                  <BadgeIcon badge={c.other.nicknameBadge} />
                  <PlusBadge plus={c.other.plus} />
                </strong>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    marginLeft: "auto",
                    flexShrink: 0,
                    whiteSpace: "nowrap",
                  }}
                >
                  {isConversationMuted(c.mutedUntil) && (
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 24 24"
                      height="15px"
                      width="15px"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.8}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-label="Уведомления выключены"
                      style={{ flexShrink: 0, alignSelf: "center", color: "var(--muted, #6b7280)" }}
                    >
                      <path d="M11 5L6 9H2v6h4l5 4V5z" />
                      <path d="M22 9l-6 6" />
                      <path d="M16 9l6 6" />
                    </svg>
                  )}
                  <span className="muted small" style={{ flexShrink: 0 }}>
                    {messageTime(c.lastMessageAt)}
                  </span>
                </span>
              </span>
              <span className="convo-last muted">
                {c.lastMessage
                  ? (c.lastMessage.senderId === user?.id ? "Вы: " : "") + c.lastMessage.text
                  : "Нет сообщений"}
              </span>
            </span>
          </Link>
        ))}
      </section>

      <section ref={threadRef} className="card chat-thread" aria-label="Переписка">
        {id ? (
          <Thread id={id} key={id} />
        ) : to && conversations.data ? (
          <NewChat username={to} />
        ) : (
          <p className="muted center chat-empty">Выберите переписку, чтобы начать общение.</p>
        )}
      </section>
    </div>
  );
}
