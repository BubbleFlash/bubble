import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { BANNER_ASPECT, type ProfileCrop } from "@commune/shared";
import { centerCrop, validateImage } from "../lib/images";
import { useUploadImage } from "../hooks/useUpload";
import { useUpdateProfile } from "../hooks/useSocial";
import { useAuth } from "../store/auth";
import ProfileDialog, { ProfileExitPrompt, ProfileFrame, useNestedProfileClose } from "./ProfileDialog";
import ImageGallery from "./ImageGallery";
import ProfileAction, { ProfileActionIcon } from "./ProfileAction";

export type ProfileImageDraft = { file: File; crop: ProfileCrop; aspect: number };

function usePreview(file: File) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const source = URL.createObjectURL(file);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [file]);
  return url;
}

function frameSize(aspect: number, zoom: number) {
  return { w: Math.max(1, aspect) * zoom, h: Math.max(1, 1 / aspect) * zoom };
}

function photoStyle(aspect: number, crop: ProfileCrop): CSSProperties {
  const { w, h } = frameSize(aspect, crop.zoom);
  return { width: w * 100 + "%", height: h * 100 + "%",
    left: (1 - w) * crop.x * 100 + "%", top: (1 - h) * crop.y * 100 + "%" };
}

export function ProfileImagePreview({ draft, alt }: { draft: ProfileImageDraft; alt: string }) {
  const url = usePreview(draft.file);
  return <img className="profile-image-preview" alt={alt} src={url} style={photoStyle(draft.aspect, draft.crop)} />;
}

// The zoom control shows progress from the minimum cover scale (1×) to 4×.
const zoomPercent = (zoom: number) => Math.round((zoom - 1) * 100 / 3);
const zoomScale = (percent: number) => (100 + 3 * Math.max(0, Math.min(100, percent))) / 100;
const clamp = (n: number) => Math.min(1, Math.max(0, n));

type GroupImageUpdate = {
  isPending: boolean;
  mutateAsync: (image: { avatarUrl: string } | { bannerUrl: string }) => Promise<unknown>;
};

export default function ProfileImageCropper({ file, initial, onClose, apply, banner = false, groupUpdate }: {
  groupUpdate?: GroupImageUpdate;
  banner?: boolean;
  file: File; initial?: ProfileCrop; onClose: () => void; apply?: (draft: ProfileImageDraft) => void;
}) {
  const url = usePreview(file);
  const frameAspect = banner ? BANNER_ASPECT : 1;
  // Ratio of the source image aspect to the visible frame aspect.
  const [aspect, setAspect] = useState(0);
  const [crop, setCrop] = useState(initial ?? centerCrop);
  const [error, setError] = useState("");
  const drag = useRef<{ id: number; left: number; top: number; start: ProfileCrop }>();
  const { user, isCurrentAccount } = useAuth();
  const upload = useUploadImage(banner ? "banner" : "avatar", crop);
  const profileUpdate = useUpdateProfile();
  const update = groupUpdate ?? profileUpdate;
  const busy = upload.isPending || update.isPending;
  const [leaving, setLeaving] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dialog = bodyRef.current?.closest("dialog");
    if (!dialog || !aspect || busy) return;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      if (drag.current) return;
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 300 : 1);
      const step = Math.sign(pixels) * Math.max(1, Math.min(10, Math.round(Math.abs(pixels) / 20)));
      setCrop(current => ({ ...current, zoom: zoomScale(zoomPercent(current.zoom) - step) }));
    };
    dialog.addEventListener("wheel", wheel, { passive: false });
    return () => dialog.removeEventListener("wheel", wheel);
  }, [aspect, busy]);
  const save = async () => {
    if (!aspect || !user) return false;
    if (apply) {
      apply({ file, crop, aspect });
      return true;
    }
    try {
      setError("");
      const result = await upload.mutateAsync(file);
      if (!isCurrentAccount(user.id)) return false;
      await update.mutateAsync(banner ? { bannerUrl: result.url } : { avatarUrl: result.url });
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить фото");
      return false;
    }
  };

  const body = (cancel: () => void, submit: () => void) => <div ref={bodyRef} className="aero-dialog-frame__body avatar-crop-body">
    <div className="avatar-crop-stage">
      <div className="avatar-crop-frame" style={{ aspectRatio: frameAspect }} tabIndex={0} role="group" aria-label="Область фото. Перетащите фото или используйте стрелки"
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0 || !aspect || busy) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { id: event.pointerId, left: event.clientX, top: event.clientY, start: crop };
        }}
        onLostPointerCapture={() => { drag.current = undefined; }}
        onPointerMove={event => {
          const move = drag.current;
          if (!move || event.pointerId !== move.id) return;
          const { w, h } = frameSize(aspect, move.start.zoom);
          const { width, height } = event.currentTarget.getBoundingClientRect();
          setCrop({ ...move.start,
            x: w === 1 ? .5 : clamp(move.start.x - (event.clientX - move.left) / (width * (w - 1))),
            y: h === 1 ? .5 : clamp(move.start.y - (event.clientY - move.top) / (height * (h - 1))),
          });
        }}
        onKeyDown={event => {
          if (busy) return;
          const dx = Number(event.key === "ArrowLeft") - Number(event.key === "ArrowRight");
          const dy = Number(event.key === "ArrowUp") - Number(event.key === "ArrowDown");
          if (!dx && !dy) return;
          event.preventDefault();
          setCrop({ ...crop, x: clamp(crop.x + dx * .04), y: clamp(crop.y + dy * .04) });
        }}>
        {url && <img src={url} alt="" draggable={false} style={aspect ? photoStyle(aspect, crop) : { visibility: "hidden" }}
          onLoad={event => setAspect(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight / frameAspect)}
          onError={() => setError("Не удалось открыть изображение")} />}
      </div>
    </div>
    <div className="avatar-crop-controls">
      <input type="range" min="0" max="100" step="1" value={zoomPercent(crop.zoom)} aria-valuetext={zoomPercent(crop.zoom) + "%"} disabled={busy || !aspect} aria-label="Масштаб"
        onChange={event => setCrop({ ...crop, zoom: zoomScale(Number(event.target.value)) })} />
      <output>{zoomPercent(crop.zoom)}%</output>
      <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setCrop(centerCrop)}>Сбросить</button>
    </div>
    <small>Перетащите изображение внутри рамки и выберите масштаб.</small>
    {error && <span role="alert" className="error">{error}</span>}
    <div className="row">
      <button type="button" className="btn btn-ghost" disabled={busy} onClick={cancel}>Отмена</button>
      <button type="button" className="btn btn-primary" disabled={busy || !aspect} onClick={submit}>
        {busy ? "Сохранение…" : apply ? "Применить" : banner ? "Сохранить баннер" : "Сохранить фото"}
      </button>
    </div>
  </div>;
  const frame = { title: banner ? "Кадрировать баннер" : "Кадрировать фото",
    className: banner ? "avatar-crop banner-crop" : "avatar-crop", busy, onClose };
  const cancel = () => {
    if (aspect && JSON.stringify(crop) !== JSON.stringify(initial)) setLeaving(true);
    else onClose();
  };
  useNestedProfileClose(cancel);
  if (!apply) return <ProfileDialog {...frame} dirty={!!aspect} save={save}>{body}</ProfileDialog>;
  const submit = async () => { if (await save()) onClose(); };
  return <>
    <ProfileFrame {...frame} onClose={cancel}>{body(cancel, submit)}</ProfileFrame>
    {leaving && <ProfileExitPrompt stay={() => setLeaving(false)} discard={onClose} save={submit} />}
  </>;
}

export function ViewableAvatar({ src, alt, children }: { src?: string | null; alt: string; children: ReactNode }) {
  if (!src) return children;
  return <ImageGallery images={[src]} alt={alt} renderTrigger={open => (
    <button type="button" className="profile-avatar-open" aria-label="Открыть аватарку"
      aria-haspopup="dialog" onClick={() => open(0)}>{children}</button>
  )} />;
}

export function EditableProfileImage({ children, banner = false, empty = false, groupUpdate }: {
  groupUpdate?: GroupImageUpdate;
  children?: ReactNode; banner?: boolean; empty?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [error, setError] = useState("");
  const label = banner ? (empty ? "Загрузить баннер" : "Изменить баннер") : groupUpdate ? "Изменить фото группы" : "Изменить фото профиля";
  return <div className={banner ? (empty ? "profile-banner-add" : "profile-banner-edit") : "profile-avatar-edit"}>
    {empty ? <ProfileAction icon="photo_camera" label={label} onClick={() => input.current?.click()} /> : (
      <button type="button" className={banner ? "profile-banner-choose" : "profile-avatar-choose"}
        aria-label={label} title={label} onClick={() => input.current?.click()}>
        {children}
        {banner ? <span className="profile-banner-pencil"><ProfileActionIcon icon="edit" /></span> :
          <span className="profile-avatar-camera"><ProfileActionIcon icon="photo_camera" /></span>}
      </button>
    )}
    <input type="file" hidden ref={input} accept="image/png,image/jpeg,image/gif,image/webp" onChange={event => {
      const next = event.target.files?.[0];
      event.target.value = "";
      if (!next) return;
      const problem = validateImage(next);
      setError(problem ?? "");
      if (!problem) setFile(next);
    }} />
    {error && <span role="alert" className="error">{error}</span>}
    {file && <ProfileImageCropper groupUpdate={groupUpdate} banner={banner} file={file} onClose={() => setFile(undefined)} />}
  </div>;
}
