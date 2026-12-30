import { useState } from "react";
import type { CommunityDTO } from "@commune/shared";
import { useAuth } from "../store/auth";
import { useUpdateCommunity } from "../hooks/useCommunities";
import AppearanceEditor, { useEditorPhotos } from "./AppearanceEditor";
import { ProfileTextarea } from "./ProfileDetails";

const tabs = ["Основное", "Оформление"] as const;
type Tab = typeof tabs[number];

export default function CommunityEditor({ community, onClose }: { community: CommunityDTO; onClose: () => void }) {
  const { user } = useAuth();
  const [initial] = useState(community);
  const [tab, setTab] = useState<Tab>("Основное");
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [error, setError] = useState("");
  const photos = useEditorPhotos(user?.id ?? "", initial, setError, true);
  const update = useUpdateCommunity(initial.slug);
  const dirty = name !== initial.name || description !== initial.description || photos.dirty;

  const save = async () => {
    if (!dirty) return true;
    if (name.trim().length < 3) {
      setTab("Основное");
      setError("В названии группы должно быть не меньше трёх символов");
      return false;
    }
    setError("");
    try {
      const images = await photos.upload();
      if (!images) return false;
      await update.mutateAsync({
        name: name !== initial.name ? name : undefined,
        description: description !== initial.description ? description : undefined,
        ...images,
      });
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить группу");
      return false;
    }
  };

  return <AppearanceEditor<Tab> title="Редактировать группу" saveLabel="Сохранить группу" tabs={tabs} tab={tab} setTab={setTab}
    busy={photos.busy || update.isPending} progress={photos.progress} error={error} dirty={dirty} save={save} onClose={onClose}>
    {tab === "Основное" ? <div className="profile-basics">
      <label>Название группы<input value={name} required minLength={3} maxLength={48} onChange={event => setName(event.target.value)} /></label>
      <label>Описание группы<ProfileTextarea rows={3} value={description} placeholder="Расскажите о группе" maxLength={280}
        onChange={event => setDescription(event.target.value)} /></label>
      <small>{description.length}/280</small>
    </div> : photos.panel}
  </AppearanceEditor>;
}
