import { useState } from "react";
import {
  DISPLAY_NAME_MAX_LENGTH, normalizeProfileFields, displayNameOf, displayNameSchema, profileDetailsSchema,
  type BadgeSettings, type ProfileDetails, type ProfileDTO,
} from "@commune/shared";
import { useUpdateProfile } from "../hooks/useSocial";
import AppearanceEditor, { useEditorPhotos } from "./AppearanceEditor";
import Icon from "./Icon";
import { BadgeEditor } from "./ProfileBadges";
import { ProfileBasics, ProfileContacts, ProfileExtra, ProfileInterests, ProfileTextarea } from "./ProfileDetails";

const sections = ["Основное", "Контакты", "Интересы", "Дополнительно", "Оформление", "Значки"] as const;
type Tab = typeof sections[number];
export default function ProfileEditor({ profile, onClose }: { profile: ProfileDTO; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("Основное");
  const tabs = profile.badges?.length ? sections : sections.slice(0, -1);
  const [initial] = useState(profile);
  const [name, setName] = useState(displayNameOf(profile));
  const [bio, setBio] = useState(profile.bio);
  const [initialDetails] = useState<ProfileDetails>(() => ({
    links: [], ...profile.details, fields: normalizeProfileFields(profile.details?.fields ?? {}),
  }));
  const [details, setDetails] = useState(initialDetails);
  const [initialBadges] = useState<BadgeSettings>({
    hidden: profile.hiddenBadgeIds ?? [], nickname: profile.nicknameBadge?.id ?? null,
  });
  const [badges, setBadges] = useState(initialBadges);
  const [error, setError] = useState("");
  const photos = useEditorPhotos(profile.id, initial, setError);
  const update = useUpdateProfile();
  const props = { value: details, onChange: setDetails };

  const detailsChanged = JSON.stringify(details) !== JSON.stringify(initialDetails);
  const badgesChanged = JSON.stringify(badges) !== JSON.stringify(initialBadges);
  const dirty = name !== displayNameOf(initial) || bio !== initial.bio || detailsChanged || badgesChanged ||
    photos.dirty;
  const save = async () => {
    if (!dirty) return true;
    if (!displayNameSchema.safeParse(name).success) {
      setTab("Основное");
      setError("Проверьте отображаемый ник");
      return false;
    }
    const parsed = profileDetailsSchema.safeParse(details);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      const [group, index] = issue.path;
      setTab(group === "links" ? "Контакты" : group === "extra" ? "Дополнительно" : "Основное");
      setError((typeof index === "number" ? "№ " + (index + 1) + " · " : "") + issue.message);
      return false;
    }
    setError("");
    try {
      const images = await photos.upload();
      if (!images) return false;
      await update.mutateAsync({
        displayName: name !== displayNameOf(initial) ? name : undefined,
        bio: bio !== initial.bio ? bio : undefined,
        details: detailsChanged ? parsed.data : undefined,
        badgeSettings: badgesChanged ? badges : undefined,
        ...images,
      });
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить профиль");
      return false;
    }
  };

  return <AppearanceEditor<Tab> title="Редактировать профиль" saveLabel="Сохранить профиль" tabs={tabs} tab={tab} setTab={setTab}
    busy={photos.busy || update.isPending} progress={photos.progress} error={error} dirty={dirty} save={save} onClose={onClose}>
      {tab === "Основное" && <div className="profile-basics">
        <label className="profile-field-wide"><span className="profile-field-label"><Icon name="user" size={15} />Отображаемый ник</span><input value={name} maxLength={DISPLAY_NAME_MAX_LENGTH} required
          onChange={event => setName(event.target.value)} /></label>
        <ProfileBasics {...props} />
        <label className="profile-field-wide"><span className="profile-field-label"><Icon name="info" size={15} />О себе</span><ProfileTextarea rows={3} maxLength={160} placeholder="Расскажите о себе" value={bio}
          onChange={event => setBio(event.target.value)} /></label>
        <small>{bio.length}/160</small>
      </div>}
      {tab === "Интересы" && <ProfileInterests {...props} />}
      {tab === "Контакты" && <ProfileContacts {...props} />}
      {tab === "Дополнительно" && <ProfileExtra {...props} />}
      {tab === "Оформление" && photos.panel}
      {tab === "Значки" && profile.badges && <BadgeEditor badges={profile.badges} value={badges} onChange={setBadges} />}
  </AppearanceEditor>;
}
