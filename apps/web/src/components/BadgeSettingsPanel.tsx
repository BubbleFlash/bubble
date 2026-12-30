import { useId, useRef, useState, type ReactNode } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CatalogBadge, Page, ProfileBadge } from "@commune/shared";
import { useDialogBackdrop } from "../hooks/useDialogBackdrop";
import { api, withQuery } from "../lib/api";
import AeroDialogTitlebar from "./AeroDialogTitlebar";
import BadgeIcon from "./BadgeIcon";

type Recipient = { _id: string; username: string };

function useBadgeCatalog(viewer: string) {
  return useInfiniteQuery({
    queryKey: ["moderation", "badges", viewer],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api<Page<CatalogBadge>>(withQuery("/moderation/badges", { cursor: pageParam }), { signal }),
    getNextPageParam: page => page.nextCursor,
  });
}

export default function BadgeSettingsPanel({ viewer }: { viewer: string }) {
  const cache = useQueryClient();
  const catalog = useBadgeCatalog(viewer);
  const create = useMutation({
    mutationFn: (body: FormData) => api<ProfileBadge>("/moderation/badges", { method: "POST", body }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ["moderation", "badges", viewer] }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api<void>("/moderation/badges/" + id, { method: "DELETE" }),
    onSettled: async () => {
      for (const key of ["profile", "feed", "post", "comments", "public", "search", "friends-list", "relationships", "conversations", "thread", "notifications"]) {
        void cache.invalidateQueries({ queryKey: [key] });
      }
      void cache.invalidateQueries({ queryKey: ["moderation", "ownedBadges"] });
      await cache.invalidateQueries({ queryKey: ["moderation", "badges", viewer] });
    },
  });
  return <section className="card moderation-action">
    <h2>Значки профиля</h2>
    <form className="badge-create" onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget;
      create.mutate(new FormData(form), { onSuccess: () => form.reset() });
    }}>
      <label>Подпись значка<input name="caption" required maxLength={200} disabled={create.isPending} /></label>
      <label>Иконка<input type="file" name="file" required accept="image/png,image/jpeg,image/webp" disabled={create.isPending} /></label>
      <button className="btn" disabled={create.isPending}>{create.isPending ? "Создание…" : "Создать значок"}</button>
    </form>
    {create.error && <p role="alert" className="error">{create.error.message}</p>}
    {create.isSuccess && <p role="status">Значок создан.</p>}
    {remove.error && <p className="error" role="alert">{remove.error.message}</p>}
    <CatalogList catalog={catalog} disabled={remove.isPending} remove={badge => {
      if (window.confirm(`Удалить значок «${badge.caption}» из каталога и снять его у всех пользователей?`)) {
        remove.mutate(badge.id);
      }
    }} />
  </section>;
}

export function UserBadgeButton({ viewer, person }: { viewer: string; person: Recipient }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const close = () => dialog.current?.close();
  const backdrop = useDialogBackdrop(close);
  return <>
    <button className="btn btn-outline" type="button" aria-haspopup="dialog" onClick={() => {
      dialog.current?.showModal();
      setOpen(true);
    }}>Значки</button>
    <dialog ref={dialog} onClose={() => setOpen(false)} className="aero-dialog-frame badge-management-dialog"
      aria-labelledby={titleId} {...backdrop}>
      <AeroDialogTitlebar title={`Значки · @${person.username}`} titleId={titleId} closeLabel="Закрыть значки" onClose={close} />
      {open && <UserBadges viewer={viewer} person={person} />}
    </dialog>
  </>;
}

function UserBadges({ viewer, person }: { viewer: string; person: Recipient }) {
  const cache = useQueryClient();
  const [showOwned, setShowOwned] = useState(false);
  const path = `/moderation/users/${person._id}/badges`;
  const queryKey = ["moderation", "ownedBadges", viewer, person._id];
  const catalog = useBadgeCatalog(viewer);
  const owned = useQuery({
    queryKey,
    queryFn: ({ signal }) => api<ProfileBadge[]>(path, { signal }),
  });
  const change = useMutation({
    mutationFn: ({ id, revoke }: { id: string; revoke: boolean }) =>
      api<void>(path + "/" + id, { method: revoke ? "DELETE" : "PUT" }),
    onSettled: async () => {
      void cache.invalidateQueries({ queryKey: ["profile", person.username.toLowerCase()] });
      await cache.invalidateQueries({ queryKey });
    },
  });
  const granted = new Set(owned.data?.map(badge => badge.id));

  return <div className="aero-dialog-frame__body badge-management">
    <div className="badge-management-tabs" role="group" aria-label="Список значков">
      <button type="button" className="btn btn-outline" aria-pressed={!showOwned} onClick={() => setShowOwned(false)}>Доступные</button>
      <button type="button" className="btn btn-outline" aria-pressed={showOwned} onClick={() => setShowOwned(true)}>
        Выданные{owned.data ? ` (${owned.data.length})` : ""}
      </button>
    </div>
    {owned.isLoading && <p role="status">Загрузка значков пользователя…</p>}
    {owned.error && <p className="error" role="alert">{owned.error.message}</p>}
    {change.error && <p className="error" role="alert">{change.error.message}</p>}
    {showOwned ? (
      <div className="badge-list">
        {owned.data?.length === 0 && <p>У пользователя пока нет значков.</p>}
        {owned.data?.map(badge => <BadgeRow key={badge.id} badge={badge}>
          <button type="button" className="btn btn-outline" disabled={owned.isFetching || change.isPending}
            onClick={() => {
              if (window.confirm(`Снять значок «${badge.caption}» у @${person.username}?`)) {
                change.mutate({ id: badge.id, revoke: true });
              }
            }}>Снять</button>
        </BadgeRow>)}
      </div>
    ) : owned.data && (
      <CatalogList catalog={catalog} excluded={granted} grant={badge => change.mutate({ id: badge.id, revoke: false })}
        disabled={owned.isFetching || change.isPending} />
    )}
  </div>;
}

function CatalogList({ catalog, excluded, grant, remove, disabled }: {
  catalog: ReturnType<typeof useBadgeCatalog>;
  excluded?: Set<string>;
  grant?: (badge: ProfileBadge) => void;
  remove?: (badge: CatalogBadge) => void;
  disabled?: boolean;
}) {
  const badges = catalog.data?.pages.flatMap(page => page.items).filter(badge => !excluded?.has(badge.id) && (!grant || !badge.deleting));
  return <>
    {catalog.isLoading && <p role="status">Загрузка каталога…</p>}
    {catalog.error && <p role="alert" className="error">{catalog.error.message}</p>}
    {badges?.length === 0 && !catalog.hasNextPage && <p>{grant ? "Нет доступных значков для выдачи." : "Пока нет значков."}</p>}
    <div className="badge-list">
      {badges?.map(badge => <BadgeRow key={badge.id} badge={badge}>
        {remove && <button type="button" className="btn btn-outline" disabled={disabled} onClick={() => remove(badge)}>
          {badge.deleting ? "Повторить удаление" : "Удалить"}
        </button>}
        {grant && <button type="button" className="btn btn-primary" disabled={disabled} onClick={() => grant(badge)}>Выдать</button>}
      </BadgeRow>)}
    </div>
    {catalog.hasNextPage && <button type="button" className="btn" disabled={catalog.isFetching}
      onClick={() => void catalog.fetchNextPage()}>Ещё значки</button>}
  </>;
}

function BadgeRow({ badge, children }: { badge: ProfileBadge; children?: ReactNode }) {
  return <div className="badge-line">
    <BadgeIcon badge={badge} tooltip={false} /><span>{badge.caption}</span>{children}
  </div>;
}
