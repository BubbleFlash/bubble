import { useId, useRef, useState, type ReactNode } from "react";
import { BANNER_ASPECT } from "@commune/shared";
import { useUploadImage } from "../hooks/useUpload";
import { validateImage } from "../lib/images";
import { useAuth } from "../store/auth";
import ProfileImageCropper, { ProfileImagePreview, type ProfileImageDraft } from "./ProfileImageCropper";
import Icon from "./Icon";
import AssetImage from "./AssetImage";
import ProfileDialog from "./ProfileDialog";

type Photo = ProfileImageDraft | null | undefined;

function PhotoPicker({ current, error, banner, group, draft, change }: {
  current?: string | null; error: (message: string) => void; banner?: boolean; group?: boolean;
  draft: Photo; change: (draft: Photo) => void;
}) {
  const [cropping, setCropping] = useState<File>();
  const input = useRef<HTMLInputElement>(null);
  const src = draft === undefined ? current : null;
  const alt = banner ? "Баннер" : group ? "Фото группы" : "Фото профиля";
  return <div className="profile-photo">
    <strong>{alt}</strong>
    <div className={banner ? "profile-photo-banner" : "profile-photo-avatar"} style={banner ? { aspectRatio: BANNER_ASPECT } : undefined}>
      {draft ? <ProfileImagePreview draft={draft} alt={alt} /> : src ? <AssetImage src={src} alt={alt} preview={banner ? "post" : "avatar"} sizes={banner ? "480px" : "96px"} /> : <Icon name="image" size={32} />}
    </div>
    <input type="file" ref={input} hidden accept="image/png,image/jpeg,image/gif,image/webp"
      onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        const problem = validateImage(file);
        error(problem ?? "");
        if (problem) return;
        setCropping(file);
      }} />
    <div className="row">
      <button className="btn" type="button" onClick={() => input.current?.click()}>
        {banner ? (src || draft ? "Сменить баннер" : "Загрузить баннер") : "Изменить фото"}
      </button>
      {draft && <button className="btn" type="button" aria-label={banner ? "Кадрировать баннер" : "Кадрировать"} onClick={() => setCropping(draft.file)}>Кадрировать</button>}
      {(src || draft) && <button className="btn btn-ghost" type="button" onClick={() => change(null)}>
        {banner ? "Удалить баннер" : "Удалить фото"}
      </button>}
      {draft !== undefined && <button className="btn" type="button" onClick={() => change(undefined)}>Вернуть</button>}
    </div>
    {cropping && <ProfileImageCropper banner={banner} file={cropping} initial={draft?.file === cropping ? draft.crop : undefined}
      apply={change} onClose={() => setCropping(undefined)} />}
  </div>;
}

export function useEditorPhotos(accountId: string, current: { avatarUrl?: string | null; bannerUrl?: string | null }, error: (message: string) => void, group = false) {
  const [avatar, setAvatar] = useState<Photo>();
  const [banner, setBanner] = useState<Photo>();
  const uploadAvatar = useUploadImage("avatar", avatar?.crop);
  const uploadBanner = useUploadImage("banner", banner?.crop);
  const { isCurrentAccount } = useAuth();
  return {
    busy: uploadAvatar.isPending || uploadBanner.isPending,
    progress: uploadAvatar.progress ?? uploadBanner.progress,
    dirty: avatar !== undefined || banner !== undefined,
    async upload() {
      const avatarUrl = avatar ? (await uploadAvatar.mutateAsync(avatar.file)).url : avatar;
      if (!isCurrentAccount(accountId)) return;
      const bannerUrl = banner ? (await uploadBanner.mutateAsync(banner.file)).url : banner;
      if (isCurrentAccount(accountId)) return { avatarUrl, bannerUrl };
    },
    panel: <div className="profile-photos">
      <PhotoPicker current={current.avatarUrl} group={group} draft={avatar} change={setAvatar} error={error} />
      <PhotoPicker banner current={current.bannerUrl} draft={banner} change={setBanner} error={error} />
    </div>,
  };
}

export default function AppearanceEditor<T extends string>({ title, saveLabel, tabs, tab, setTab, busy, dirty, save, onClose, error, progress, children }: {
  title: string; saveLabel: string; tabs: readonly T[]; tab: T; setTab: (tab: T) => void;
  busy: boolean; dirty: boolean; save: () => Promise<boolean>; onClose: () => void;
  error: string; progress: number | null; children: ReactNode;
}) {
  const panel = useId();
  return <ProfileDialog title={title} className="profile-editor" busy={busy} dirty={dirty} save={save} onClose={onClose}>
    {(cancel, submit) =>
    <form className="aero-dialog-frame__body profile-editor-body" onSubmit={event => { event.preventDefault(); submit(); }} noValidate>
      <div role="tablist" aria-label={title} className="tabs feed-tabs profile-editor-tabs">
        {tabs.map((item, index) => <button key={item} type="button" role="tab" className={tab === item ? "tab active" : "tab"} id={panel + index}
          aria-controls={panel} aria-selected={tab === item} tabIndex={tab === item ? 0 : -1}
          onClick={() => setTab(item)}
          onKeyDown={event => {
            const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
              Home: 0, End: tabs.length - 1 }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            setTab(tabs[next]!);
            document.getElementById(panel + next)?.focus();
          }}>{item}</button>)}
      </div>
      <div key={tab} role="tabpanel" className="profile-editor-panel" id={panel} aria-labelledby={panel + tabs.indexOf(tab)}>
        <fieldset disabled={busy}>{children}</fieldset>
      </div>
      <footer>
        {error && <span role="alert" className="error">{error}</span>}
        <button className="btn btn-ghost" type="button" disabled={busy} onClick={cancel}>Отмена</button>
        <button className="btn" type="submit" aria-label={saveLabel} disabled={busy}>
          {progress !== null ? "Загрузка " + progress + "%" : busy ? "Сохранение…" : "Сохранить"}
        </button>
      </footer>
    </form>}
  </ProfileDialog>;
}
