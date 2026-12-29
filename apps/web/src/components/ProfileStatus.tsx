import { useEffect, useRef, useState } from "react";
import { statusMinutes, type ProfileDTO } from "@commune/shared";
import { useUpdateProfile } from "../hooks/useSocial";
import ProfileDialog from "./ProfileDialog";
import EmojiInputButton from "./EmojiInputButton";

export default function ProfileStatus({ value, owner }: { value: ProfileDTO["status"]; owner: boolean }) {
  const update = useUpdateProfile();
  const field = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [minutes, setMinutes] = useState<number | null>(null);
  const [expired, setExpired] = useState<string>();
  const until = value?.expiresAt;
  useEffect(() => {
    if (!until) return;
    const timer = window.setTimeout(() => setExpired(until), Math.max(0, Date.parse(until) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [until]);
  const status = until && (expired === until || Date.parse(until) <= Date.now()) ? undefined : value;
  const save = async () => {
    if (!text.trim() && !status) return false;
    try {
      await update.mutateAsync({ status: text.trim() ? { text, minutes } : null });
      return true;
    } catch { return false; }
  };
  if (!owner) return status ? <div className="profile-status">{status.text}</div> : null;
  return <>
    <button className="profile-status" type="button" aria-label={status ? "Изменить статус" : "Добавить статус"}
      title={status?.expiresAt ? "До " + new Date(status.expiresAt).toLocaleString("ru-RU") : undefined}
      onClick={() => { update.reset(); setText(status?.text ?? ""); setMinutes(null); setEditing(true); }}>
      {status?.text ?? "+ Добавить статус"}
    </button>
    {editing && <ProfileDialog title="Статус" className="profile-status-dialog" busy={update.isPending}
      dirty={text !== (status?.text ?? "") || minutes !== null} save={save} onClose={() => setEditing(false)}>
      {(cancel, submit) =>
      <form className="aero-dialog-frame__body profile-status-edit" onSubmit={event => {
        event.preventDefault();
        if (text.trim()) submit();
      }}>
        <div>
          <input ref={field} aria-label="Текст статуса" value={text} required maxLength={128}
            onChange={event => setText(event.target.value)} />
          <EmojiInputButton inDialog field={field} value={text} onChange={setText} maxLength={128} />
        </div>
        <select aria-label="Снять статус" value={minutes ?? ""} onChange={event => setMinutes(Number(event.target.value) || null)}>
          <option value="">До ручного удаления</option>
          {statusMinutes.map((n, i) => <option key={n} value={n}>{["30 минут", "1 час", "4 часа", "24 часа"][i]}</option>)}
        </select>
        <div className="row">
          <button className="btn" disabled={!text.trim() || update.isPending}>Сохранить</button>
          {status && <button className="btn" type="button" onClick={() => update.mutate({ status: null }, { onSuccess: () => setEditing(false) })} disabled={update.isPending}>Снять</button>}
          <button className="btn btn-ghost" type="button" onClick={cancel} disabled={update.isPending}>Отмена</button>
        </div>
        {update.isError && <p className="error" role="alert">{update.error.message}</p>}
      </form>}
    </ProfileDialog>}
  </>;
}
