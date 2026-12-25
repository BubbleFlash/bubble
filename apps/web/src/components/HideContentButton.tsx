import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { canAccessModeration } from "@commune/shared";
import { useAuth } from "../store/auth";
import { api } from "../lib/api";
import { violationReasons } from "../lib/moderationReasons";
import AeroTitlebar from "./AeroTitlebar";
import Icon from "./Icon";
import { useDialogBackdrop } from "../hooks/useDialogBackdrop";

export default function HideContentButton({ kind, id, mine, canHideForReview, canHideWallpaper }: {
  kind: "comment" | "wallpaper"; id: string; mine: boolean; canHideForReview?: boolean; canHideWallpaper?: boolean;
}) {
  const { user } = useAuth();
  const cache = useQueryClient();
  const junior = user?.role === "juniorModerator";
  const allowed = kind === "wallpaper"
    ? canAccessModeration(user?.role) && canHideWallpaper
    : !mine && (user?.role === "admin" || user?.role === "moderator" || (junior && canHideForReview));
  const subject = kind === "comment" ? "комментарий" : "фон";
  const label = `Скрыть ${subject}${junior ? " до проверки" : ""}`;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [custom, setCustom] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const hide = useMutation({
    mutationFn: (selected: string) => api<void>(`/moderation/content/${kind}/${id}`, { method: "POST", body: { state: "hidden", reason: selected } }),
    onSuccess: () => {
      setOpen(false);
      for (const key of ["feed", "post", "comments", "search", "thread", "wallpapers", "moderation"]) void cache.invalidateQueries({ queryKey: [key] });
    },
  });
  useEffect(() => { if (open && !dialog.current?.open) dialog.current?.showModal(); }, [open]);
  const close = () => { if (!hide.isPending) setOpen(false); };
  const backdrop = useDialogBackdrop(close);
  if (!allowed) {
    return kind === "wallpaper" && canAccessModeration(user?.role) ? (
      <button type="button" disabled aria-label="Скрытие недоступно" title="Недостаточно прав для скрытия этого фона"><Icon name="eye-off" size={14} /></button>
    ) : null;
  }
  const selected = reason === "other" ? custom.trim() : reason;
  const portalRoot = open ? trigger.current?.closest(".aero-home .container") : null;
  return <>
    <button ref={trigger} type="button" className={kind === "comment" ? "btn btn-ghost comment-report" : undefined} aria-label={label} title={label} onClick={() => {
      setReason(""); setCustom(""); hide.reset(); setOpen(true);
    }}><Icon name="eye-off" size={kind === "wallpaper" ? 14 : 15} /></button>
    {portalRoot && createPortal(<dialog ref={dialog} {...backdrop} className="aero-dialog moderation-dialog" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); close(); }}>
      <AeroTitlebar closeLabel="Закрыть окно" onClose={close}><h2 id={titleId}>{label}</h2></AeroTitlebar>
      <form className="aero-dialog__body moderation-action" onSubmit={event => { event.preventDefault(); if (selected) hide.mutate(selected); }}>
        <p>Материал исчезнет с сайта. {junior ? "Его рассмотрит модератор или администратор." : "Его можно восстановить в панели модерации."}</p>
        <label>Причина<select required value={reason} onChange={event => setReason(event.target.value)}><option value="">Выберите причину</option>{violationReasons.map(option => <option key={option}>{option}</option>)}<option value="other">Другая причина</option></select></label>
        {reason === "other" && <label>Укажите причину<textarea required maxLength={500} value={custom} onChange={event => setCustom(event.target.value)} /></label>}
        <div className="moderation-buttons"><button className="btn" disabled={!selected || hide.isPending}>Скрыть</button><button type="button" className="btn btn-outline" disabled={hide.isPending} onClick={close}>Отмена</button></div>
        {hide.error && <p className="error" role="alert">{hide.error.message}</p>}
      </form>
    </dialog>, portalRoot)}
  </>;
}
