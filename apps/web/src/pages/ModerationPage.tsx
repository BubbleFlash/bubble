import BadgeSettingsPanel, { UserBadgeButton } from "../components/BadgeSettingsPanel";
import { Fragment, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { api, API_BASE, getAccessToken, tryRefresh, withQuery } from "../lib/api";
import { useAuth } from "../store/auth";
import { REASON_LABELS } from "../components/ReportForm";
import { canAccessModeration, wallpaperHideAuthorRoles, type AdminCommunityAddressDTO, type AvatarFrame, type MusicAttachmentDTO, type PollInput, type ReportReason, type Role } from "@commune/shared";
import Avatar from "../components/Avatar";
import { LinkedText } from "../components/LinkContent";
import ImageGallery from "../components/ImageGallery";
import MusicAttachments from "../components/MusicAttachments";
import Icon, { type IconName } from "../components/Icon";
import AeroTitlebar from "../components/AeroTitlebar";
import { useDialogBackdrop } from "../hooks/useDialogBackdrop";
import TestGateSettings from "../components/TestGateSettings";
import RateLimitSettings from "../components/RateLimitSettings";
import RegistrationSettings from "../components/RegistrationSettings";
import FundraiserSettings from "../components/FundraiserSettings";
import { violationReasons } from "../lib/moderationReasons";
import DevelopmentWidgetSettings from "../components/DevelopmentWidgetSettings";
import SiteContentSettings from "../components/SiteContentSettings";
import SiteTeamSettings from "../components/SiteTeamSettings";
import FeedPinButton from "../components/FeedPinButton";
import GameCatalogSettings from "../components/GameCatalogSettings";

type Kind = "post" | "comment" | "wallpaper";
type State = "published" | "hidden" | "removed" | "withdrawn";
const states: Record<State, string> = {
  published: "Опубликовано",
  hidden: "Скрыто",
  removed: "Удалено",
  withdrawn: "Удалено автором или управляющим группы",
};
type Status = "open" | "resolved" | "dismissed";
type Person = {
  _id: string;
  username: string;
  displayName?: string;
  role?: Role;
  avatarUrl?: string | null;
  avatarFrame?: AvatarFrame | null;
};
type Restriction = { reason: string; until?: string | null };
type User = Person & {
  accountRestriction?: Restriction;
  publishingRestriction?: Restriction;
  canLiftPublishing?: boolean;
  warnings?: Array<{ _id: string; reason: string; time: string }>;
};
type Report = {
  _id: string;
  status?: Status | null;
  kind: Kind | "frame";
  current?: boolean;
  post: string;
  canPinPost?: boolean;
  canOpenPost?: boolean;
  reason: ReportReason;
  details?: string;
  decision?: string;
  reporter?: Person;
  author?: Person;
  snapshot?: { content?: string };
  target?: {
    _id: string;
    content?: string;
    poll?: PollInput;
    name?: string;
    imageUrl?: string;
    imageUrls?: string[];
    createdAt?: string;
    moderationState?: State;
    moderationReviewPending?: boolean;
    purgedAt?: string;
    deletionPending?: boolean;
  };
};
function PollContent({ poll }: { poll: PollInput }) {
  return <section className="poll-card" aria-label="Опрос">
    <strong>{poll.question}</strong>
    <ul>{poll.options.map((option, index) => <li key={index}>{option}</li>)}</ul>
  </section>;
}
type History = {
  kind: string;
  target: string;
  targetUsername?: string;
  actorName?: string;
  event: {
    _id: string;
    action: string;
    reason: string;
    actor: string;
    actorRole: string;
    time: string;
    until?: string;
  };
};
type Page<T> = { items: T[]; nextCursor: string | null };

const measures = {
  warning: "Предупреждение",
  publishing: "Запрет публикаций",
  permanentPublishing: "Запрет публикаций бессрочно",
  temporary: "Временная блокировка",
  permanent: "Бессрочная блокировка",
  liftPublishing: "Снять запрет публикаций",
  liftAccount: "Разблокировать",
};
const actions: Record<string, string> = {
  ...measures,
  liftWarning: "Снятие предупреждения",
  published: "Восстановление",
  hidden: "Скрытие",
  removed: "Удаление",
  removeFrame: "Рамка снята",
  dismissed: "Жалоба отклонена",
  resolved: "Жалоба рассмотрена",
  "role:moderator": "Назначение модератора",
  "role:juniorModerator": "Назначение младшего модератора",
  "role:user": "Снятие роли",
};
const entities: Record<string, string> = {
  user: "Пользователь",
  post: "Запись",
  comment: "Комментарий",
  wallpaper: "Фон",
  postReport: "Жалоба на запись",
  commentReport: "Жалоба на комментарий",
  wallpaperReport: "Жалоба на фон",
  frameReport: "Жалоба на рамку",
};

const reasonOptions = {
  violation: violationReasons,
  restore: ["Пересмотр решения", "Ошибка модерации", "Нарушение устранено"],
  dismiss: ["Жалоба необоснованна", "Нарушение не обнаружено", "Недостаточно данных"],
  resolve: ["Приняты меры", "Нарушение устранено", "Обращение рассмотрено"],
  appoint: ["Назначение в команду модерации", "Расширение команды модерации", "Испытательный срок"],
  removeRole: ["По просьбе модератора", "Изменение состава команды", "Невыполнение обязанностей", "Нарушение правил модерации"],
} as const;
type ReasonKind = keyof typeof reasonOptions;

function ActionForm({
  label,
  onAction,
  timed = false,
  icon,
  reasonKind,
}: {
  label: string;
  onAction: (reason: string, minutes?: number) => Promise<void>;
  timed?: boolean;
  icon?: IconName;
  reasonKind: ReasonKind;
}) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  const [selectedReason, setSelectedReason] = useState("");
  const mutation = useMutation({
    mutationFn: ({ reason, minutes }: { reason: string; minutes?: number }) =>
      onAction(reason, minutes),
    onSuccess: () => setOpen(false),
  });
  const backdrop = useDialogBackdrop(() => { if (!mutation.isPending) setOpen(false); });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    mutation.mutate({
      reason: selectedReason === "other" ? String(fields.get("reason")).trim() : selectedReason,
      minutes: timed ? Number(fields.get("minutes")) : undefined,
    });
  }
  return (
    <>
      <button
        type="button"
        className={icon ? "btn btn-outline moderation-icon-action" : "btn btn-outline"}
        aria-label={icon ? label : undefined}
        title={icon ? label : undefined}
        onClick={() => {
          mutation.reset();
          setSelectedReason("");
          setOpen(true);
        }}
      >
        {icon ? <Icon name={icon} size={19} /> : label}
      </button>
      {open && (
        <dialog
          ref={dialog}
          {...backdrop}
          className="aero-dialog moderation-dialog"
          aria-labelledby={titleId}
          onCancel={(event) => {
            event.preventDefault();
            if (!mutation.isPending) setOpen(false);
          }}
        >
          <AeroTitlebar
            closeLabel="Закрыть окно"
            onClose={() => {
              if (!mutation.isPending) setOpen(false);
            }}
          >
            <h2 id={titleId}>{label}</h2>
          </AeroTitlebar>
          <form className="aero-dialog__body moderation-action" onSubmit={submit}>
            {label === "Скрыть" && <p>Материал исчезнет с сайта. Его можно будет восстановить в разделе «Контент».</p>}
            {label === "Удалить" && <p>Материал будет удалён без возможности восстановления. Общие вложения сохранятся, если используются в других материалах. Запись об удалении останется в журнале.</p>}
            <label>
              Причина
              <select
                required
                value={selectedReason}
                onChange={(event) => setSelectedReason(event.target.value)}
              >
                <option value="">Выберите причину</option>
                {reasonOptions[reasonKind].map((reason) => <option key={reason} value={reason}>{reason}</option>)}
                <option value="other">Другая причина</option>
              </select>
            </label>
            {selectedReason === "other" && (
              <label>
                Укажите причину
                <textarea name="reason" required maxLength={500} />
              </label>
            )}
            {timed && (
              <label>
                Срок в минутах
                <input
                  name="minutes"
                  type="number"
                  min={1}
                  max={525600}
                  required
                  defaultValue={60}
                />
              </label>
            )}
            <div className="moderation-buttons">
              <button className="btn" disabled={mutation.isPending}>
                Подтвердить
              </button>
              <button
                className="btn btn-outline"
                type="button"
                disabled={mutation.isPending}
                onClick={() => setOpen(false)}
              >
                Отмена
              </button>
            </div>
            {mutation.error && (
              <p className="error" role="alert">
                {mutation.error.message}
              </p>
            )}
          </form>
        </dialog>
      )}
    </>
  );
}

function UserActions({
  target,
  role,
  self,
  send,
}: {
  target: User;
  role: Role;
  self: string;
  send: Send;
}) {
  const admin = role === "admin";
  const junior = role === "juniorModerator";
  if (target._id === self || target.role === "admin" || (!admin && target.role === "moderator") ||
    (junior && canAccessModeration(target.role)))
    return null;
  const permanent = target.accountRestriction && !target.accountRestriction.until;
  const available: Array<keyof typeof measures> = [];
  if (!junior || !target.publishingRestriction) available.push("publishing", "permanentPublishing");
  if (!junior) {
    available.unshift("warning");
    if (admin || !permanent) available.push("temporary");
    if (admin) available.push("permanent");
  }
  if (target.publishingRestriction && (!junior || target.canLiftPublishing)) available.push("liftPublishing");
  if (!junior && target.accountRestriction && (admin || !permanent)) available.push("liftAccount");
  const changeRole = (next: Role, reason: string) =>
    send("/moderation/users/" + target._id + "/role", { role: next, reason }, "PATCH");
  return (
    <div className="moderation-buttons">
      {available.map((action) => (
        <ActionForm
          key={action}
          label={measures[action]}
          reasonKind={action === "liftPublishing" || action === "liftAccount" ? "restore" : "violation"}
          timed={action === "publishing" || action === "temporary"}
          onAction={(reason, minutes) =>
            send("/moderation/users/" + target._id + "/measures", { action, reason, minutes })
          }
        />
      ))}
      {admin && (
        <ActionForm
          label={target.role === "moderator" ? "Снять роль модератора" : "Назначить модератором"}
          reasonKind={target.role === "moderator" ? "removeRole" : "appoint"}
          onAction={(reason) => changeRole(target.role === "moderator" ? "user" : "moderator", reason)}
        />
      )}
      {!junior && target.role !== "moderator" && (
        <ActionForm
          label={target.role === "juniorModerator" ? "Снять роль младшего модератора" : "Назначить младшим модератором"}
          reasonKind={target.role === "juniorModerator" ? "removeRole" : "appoint"}
          onAction={(reason) => changeRole(target.role === "juniorModerator" ? "user" : "juniorModerator", reason)}
        />
      )}
    </div>
  );
}

type Send = (path: string, body: object, method?: string) => Promise<void>;

function ModerationHelp({ junior }: { junior: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  return <>
    <button ref={button} type="button" className="btn btn-outline moderation-help-button"
      aria-label="Информация о модерации" title="Информация о модерации"
      onClick={() => dialog.current?.showModal()}>
      <Icon name="info" size={20} />
    </button>
    <dialog ref={dialog} className="aero-dialog moderation-dialog" aria-labelledby={titleId}
      onClose={() => button.current?.focus()}>
      <AeroTitlebar closeLabel="Закрыть справку" onClose={() => dialog.current?.close()}>
        <h2 id={titleId}>Информация о модерации</h2>
      </AeroTitlebar>
      <div className="aero-dialog__body moderation-help-body">
        {junior ? <>
          <p>В разделе «Жалобы» можно просматривать все жалобы и причины решений. Записи, комментарии и фоны можно скрыть до проверки старшим составом из меню материала или открытой жалобы.</p>
          <p>Во вкладке «Журнал» отображаются материалы, которые вы скрыли, и причины скрытия.</p>
          <p>В разделе «Пользователи» можно запретить публикации на выбранный срок или бессрочно. Здесь же можно снять выданный вами запрет.</p>
        </> : <>
        <p><strong>Сначала проверьте контекст.</strong> Откройте жалобу, сам материал и историю автора. Если данных недостаточно или нарушения нет, отклоните жалобу и укажите причину.</p>
        <p><strong>Нарушающий материал.</strong> Скройте запись, комментарий или фон, если решение может потребовать пересмотра: скрытое можно восстановить во вкладке «Контент». Удаление необратимо. Чужую запись также можно удалить прямо из её карточки с указанием причины.</p>
        <p><strong>После проверки жалобы.</strong> При скрытии или удалении открытые жалобы закрываются автоматически. Если запись скрыл младший модератор, подтвердите скрытие или восстановите запись и укажите итог по жалобе.</p>
        <p><strong>Действия с пользователем.</strong> Во вкладке «Пользователи» найдите аккаунт и изучите историю. Запрет публикаций можно выдать на срок или бессрочно. При пересмотре снимите ограничение или предупреждение с причиной.</p>
        <p><strong>Полномочия.</strong> Младших модераторов назначают и снимают модераторы и администраторы. Назначение модераторов и бессрочная блокировка аккаунта доступны администратору.</p>
        <p><strong>Журнал.</strong> Проверяйте автора действия, дату и причину. Указывайте понятную причину каждого решения, чтобы его можно было пересмотреть.</p>
        </>}
        <button type="button" className="btn" onClick={() => dialog.current?.close()}>Понятно</button>
      </div>
    </dialog>
  </>;
}

function ModeratedImages({ postId, count, kind = "post", reportId }: { postId: string; count: number; kind?: Kind; reportId?: string }) {
  const [images, setImages] = useState<string[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const urls: string[] = [];
    const load = async (index: number) => {
      const url = API_BASE + withQuery("/moderation/content/" + kind + "/" + postId + "/images/" + index, { report: reportId });
      const request = () => fetch(url, { signal: controller.signal, headers: { Authorization: "Bearer " + getAccessToken() } });
      let response = await request();
      if (response.status === 401 && !controller.signal.aborted && await tryRefresh()) response = await request();
      if (!response.ok) throw new Error("Image unavailable");
      const objectUrl = URL.createObjectURL(await response.blob());
      if (!active) URL.revokeObjectURL(objectUrl);
      else urls.push(objectUrl);
      return objectUrl;
    };
    setImages([]);
    setError(false);
    void Promise.allSettled(Array.from({ length: count }, (_, index) => load(index)))
      .then((results) => {
        if (!active) return;
        setImages(results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []));
        setError(results.some((result) => result.status === "rejected"));
      });
    return () => { active = false; controller.abort(); urls.forEach((url) => URL.revokeObjectURL(url)); };
  }, [postId, count, kind, reportId]);
  return <>
    {images.length > 0 && <ImageGallery images={images} alt="Вложение записи" />}
    {error && <p className="error">Не удалось загрузить вложения.</p>}
    {!error && images.length === 0 && <p className="muted">Загрузка вложений…</p>}
  </>;
}

function Pager({
  cursor,
  next,
  setCursor,
}: {
  cursor?: string;
  next?: string | null;
  setCursor: (next?: string) => void;
}) {
  return (
    <div className="moderation-buttons">
      {cursor && (
        <button className="btn btn-outline" onClick={() => setCursor()}>
          К первой странице
        </button>
      )}
      {next && (
        <button className="btn btn-outline" onClick={() => setCursor(next)}>
          Следующая страница
        </button>
      )}
    </div>
  );
}

function PublicAddressForm({ value, label, onSave }: {
  value: string;
  label: string;
  onSave: (previous: string, value: string) => Promise<void>;
}) {
  const [previous, setPrevious] = useState<string>();
  const save = useMutation({
    mutationFn: (next: string) => onSave(previous!, next),
    onSuccess: () => setPrevious(undefined),
  });
  if (previous === undefined) return (
    <button type="button" className="btn btn-outline" onClick={() => {
      save.reset();
      setPrevious(value);
    }}>Изменить {label}</button>
  );
  return (
    <form className="moderation-buttons" onSubmit={(event) => {
      event.preventDefault();
      const next = String(new FormData(event.currentTarget).get("address")).trim();
      if (next !== previous && !save.isPending) save.mutate(next);
    }}>
      <label>
        Новый {label}{" "}
        <input name="address" defaultValue={previous} required minLength={3} maxLength={24} pattern="[A-Za-z0-9_]{3,24}" />
      </label>
      <button className="btn" disabled={save.isPending}>Сохранить</button>
      <button type="button" className="btn btn-outline" disabled={save.isPending} onClick={() => setPrevious(undefined)}>Отменить</button>
      {save.error && <p className="error" role="alert">{save.error.message}</p>}
    </form>
  );
}

function CommunityAddresses() {
  const cache = useQueryClient();
  const [q, setQuery] = useState("");
  const [cursor, setCursor] = useState<string>();
  const [saved, setSaved] = useState<{ slug: string; name: string }>();
  const groups = useQuery({
    queryKey: ["moderation", "community-addresses", q, cursor],
    queryFn: ({ signal }) => api<Page<AdminCommunityAddressDTO>>(withQuery("/admin/communities", { q, cursor }), { signal }),
  });
  return (
    <>
      <form className="moderation-buttons" onSubmit={(event) => {
        event.preventDefault();
        setQuery(String(new FormData(event.currentTarget).get("search")).trim());
        setCursor(undefined);
        setSaved(undefined);
      }}>
        <label>Название, адрес или внутренний ID группы <input name="search" maxLength={48} defaultValue={q} /></label>
        <button className="btn">Найти</button>
      </form>
      {saved && <p role="status">Новый адрес группы «{saved.name}» — <Link to={`/c/${saved.slug}`}>/c/{saved.slug}</Link>.</p>}
      {groups.isLoading && <p>Загрузка…</p>}
      {groups.error && <p className="error" role="alert">{groups.error.message}</p>}
      {groups.data?.items.length === 0 && <p>Группы не найдены.</p>}
      {groups.data?.items.map((group) => (
        <article className="card moderation-card" key={group.id}>
          <strong>{group.name} · /c/{group.slug}</strong>
          <p>Внутренний ID группы <code>{group.id}</code></p>
          {group.owner && <p>Владелец {group.owner.displayName || group.owner.username} · @{group.owner.username} · <code>{group.owner.id}</code></p>}
          <PublicAddressForm value={group.slug} label="адрес группы" onSave={async (previous, slug) => {
            const result = await api<{ slug: string }>(`/admin/communities/${group.id}/slug`, { method: "PATCH", body: { previous, slug } });
            setSaved({ slug: result.slug, name: group.name });
            void cache.invalidateQueries();
          }} />
        </article>
      ))}
      <Pager cursor={cursor} next={groups.data?.nextCursor} setCursor={setCursor} />
    </>
  );
}

function HistoryList({ user, send }: { user?: string; send?: Send }) {
  const { user: viewer } = useAuth();
  const junior = viewer?.role === "juniorModerator";
  const [cursor, setCursor] = useState<string>();
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<string>();
  const history = useQuery({
    queryKey: ["moderation", "history", viewer?.id, viewer?.role, user, cursor, filters],
    queryFn: ({ signal }) =>
      api<Page<History>>(withQuery("/moderation/history", junior ? { cursor } : { user, cursor, ...filters }), { signal }),
  });
  return (
    <>
      {junior && <p className="muted">Ваши действия по скрытию материалов.</p>}
      {!user && !junior && (
        <form
          className="card moderation-card"
          onSubmit={(event) => {
            event.preventDefault();
            const entries = Array.from(
              new FormData(event.currentTarget),
              ([key, value]) => [key, String(value).trim()] as const,
            );
            setFilters(
              Object.fromEntries(
                entries
                  .filter(([, value]) => value)
                  .map(([key, value]) => [
                    key,
                    key === "from" || key === "to" ? new Date(value).toISOString() : value,
                  ]),
              ),
            );
            setCursor(undefined);
          }}
        >
          <div className="moderation-buttons">
            <label>
              Исполнитель <input name="actor" maxLength={32} />
            </label>
            <label>
              ID цели <input name="target" pattern="[a-fA-F0-9]{24}" />
            </label>
            <label>
              Действие{" "}
              <select name="action">
                <option value="">Все</option>
                {Object.entries(actions).map(([key, value]) => (
                  <option key={key} value={key}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            <label>
              С <input type="datetime-local" name="from" />
            </label>
            <label>
              По <input type="datetime-local" name="to" />
            </label>
          </div>
          <div className="moderation-buttons">
            <button className="btn">Применить</button>
          </div>
        </form>
      )}
      {history.isLoading && <p>Загрузка…</p>}
      {history.error && (
        <p role="alert" className="error">
          {history.error.message}
        </p>
      )}
      {history.data?.items.length === 0 && <p>{junior ? "Вы ещё не скрывали материалы." : "История пуста."}</p>}
      {history.data?.items.map(({ kind, target, targetUsername, actorName, event }) => (
        <Fragment key={event._id}>
        <article className="card moderation-card">
          <strong>{actions[event.action] ?? event.action}</strong>
          <p>{event.reason}</p>
          <p className="muted">
            {actorName ? "@" + actorName : event.actor} ·{" "}
            {new Date(event.time).toLocaleString("ru-RU")}
          </p>
          {!user && (
            <p className="muted">
              {entities[kind]} · {kind === "user" ? (
                targetUsername
                  ? <Link to={`/u/${encodeURIComponent(targetUsername)}`}>@{targetUsername}</Link>
                  : "Аккаунт недоступен"
              ) : target}
            </p>
          )}
          {event.until && <p>До {new Date(event.until).toLocaleString("ru-RU")}</p>}
          {(kind === "post" || kind === "comment" || kind === "wallpaper") && event.action === "hidden" && (
            <button type="button" className="btn btn-outline" aria-expanded={preview === event._id}
              onClick={() => setPreview(preview === event._id ? undefined : event._id)}>
              {preview === event._id ? "Свернуть просмотр" : kind === "post" ? "Посмотреть запись" : kind === "comment" ? "Посмотреть комментарий" : "Посмотреть фон"}
            </button>
          )}
        </article>
        {preview === event._id && <Content previewId={target} previewKind={kind as Kind} send={send} />}
        </Fragment>
      ))}
      <Pager cursor={cursor} next={history.data?.nextCursor} setCursor={setCursor} />
    </>
  );
}

function Reports({ send, openUser, junior }: { send: Send; openUser: (account: Person) => void; junior: boolean }) {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const reportId = /^[a-f0-9]{24}$/i.test(params.get("report") ?? "") ? params.get("report")! : undefined;
  const reportKind = params.get("kind");
  const selectedKind = reportId && (reportKind === "post" || reportKind === "comment" || reportKind === "wallpaper" || reportKind === "frame") ? reportKind : undefined;
  const [kind, setKind] = useState<Report["kind"] | "all">("all");
  const [status, setStatus] = useState<Status | "all">("open");
  const [cursor, setCursor] = useState<string>();
  const queue = useQuery({
    queryKey: selectedKind ? ["moderation", "report", selectedKind, reportId, junior] : ["moderation", "reports", kind, status, cursor, ...(junior ? ["juniorModerator"] : [])],
    queryFn: ({ signal }) => api<Page<Report>>(withQuery("/moderation/reports", selectedKind ? { kind: selectedKind, status: "all", report: reportId } : { kind, status, cursor }), { signal }),
    refetchOnMount: "always",
    staleTime: 0,
  });
  return (
    <>
      {selectedKind && <button type="button" className="btn btn-outline" onClick={() => setParams({})}>Все жалобы</button>}
      {!selectedKind && <div className="moderation-buttons">
        <label>
          Тип{" "}
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as Report["kind"] | "all");
              setCursor(undefined);
            }}
          >
            <option value="all">Все жалобы</option>
            <option value="post">Записи</option>
            <option value="comment">Комментарии</option>
            <option value="wallpaper">Фоны</option>
            <option value="frame">Рамки аватаров</option>
          </select>
        </label>
        <label>
          Статус{" "}
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as Status | "all");
              setCursor(undefined);
            }}
          >
            <option value="open">Открытые</option>
            <option value="resolved">Решённые</option>
            <option value="dismissed">Отклонённые</option>
            <option value="all">Все статусы</option>
          </select>
        </label>
      </div>}
      {queue.isLoading && <p>Загрузка…</p>}
      {queue.error && (
        <p className="error" role="alert">
          {queue.error.message}
        </p>
      )}
      {queue.data?.items.length === 0 && <p>{selectedKind ? "Жалоба не найдена." : "Жалоб в этом разделе нет."}</p>}
      {queue.data?.items.map((report) => {
        const contentState = report.target?.moderationState ?? "published";
        const reportKind = report.kind;
        const path = "/moderation/content/" + reportKind + "/" + report.post;
        const authorsCanBeModerated = reportKind === "wallpaper"
          ? Boolean(report.author && wallpaperHideAuthorRoles(user?.role).includes(report.author.role ?? "user"))
          : !junior || Boolean(report.author && !canAccessModeration(report.author.role));
        const pending = contentState === "hidden" && report.target?.moderationReviewPending;
        const reportIsOpen = !report.status || report.status === "open";
        const canHide = authorsCanBeModerated && (contentState === "published" || (!junior && pending)) &&
          (!junior || reportIsOpen);
        return (
          <article className="card moderation-card" key={report._id}>
            <div className="moderation-report-header">
              <strong>{REASON_LABELS[report.reason]}</strong>
            <div className="moderation-buttons moderation-report-actions">
              {report.canPinPost && <FeedPinButton postId={report.post} />}
              {reportKind === "frame" && report.current && reportIsOpen && !junior &&
                report.author && report.author._id !== user?.id && report.author.role !== "admin" &&
                (user?.role === "admin" || report.author.role !== "moderator") && (
                <ActionForm label="Снять рамку" reasonKind="violation" icon="trash"
                  onAction={reason => send("/moderation/reports/frame/" + report._id, { status: "remove", reason })} />
              )}
              {report.target && contentState !== "withdrawn" && (
                <>
                  {canHide && (
                    <ActionForm
                      label={pending ? "Подтвердить скрытие" : junior ? "Скрыть до проверки" : "Скрыть"}
                      reasonKind="violation"
                      icon="eye"
                      onAction={(reason) =>
                        send(path, { state: "hidden", reason, reportId: report._id })
                      }
                    />
                  )}
                  {!junior && (contentState !== "removed" || !report.target?.purgedAt || report.target?.deletionPending) && (
                    <ActionForm
                      label="Удалить"
                      reasonKind="violation"
                      icon="trash"
                      onAction={(reason) =>
                        send(path, { state: "removed", reason, reportId: report._id })
                      }
                    />
                  )}
                  {!junior && contentState === "hidden" && (
                    <ActionForm
                      label="Восстановить"
                      reasonKind="restore"
                      icon="back"
                      onAction={(reason) =>
                        send(path, { state: "published", reason, reportId: report._id })
                      }
                    />
                  )}
                </>
              )}
              {!junior && !pending && reportIsOpen && (
                <>
                  <ActionForm
                    label="Отклонить"
                    reasonKind="dismiss"
                    icon="close"
                    onAction={(reason) =>
                      send("/moderation/reports/" + reportKind + "/" + report._id, {
                        status: "dismissed",
                        reason,
                      })
                    }
                  />
                  <ActionForm
                    label="Закрыть как решённую"
                    reasonKind="resolve"
                    icon="check"
                    onAction={(reason) =>
                      send("/moderation/reports/" + reportKind + "/" + report._id, {
                        status: "resolved",
                        reason,
                      })
                    }
                  />
                </>
              )}
            </div>
            </div>
            {pending && <p className="muted">Материал скрыт младшим модератором и ожидает проверки.</p>}
            {reportKind === "frame" && <p><strong>Жалоба на рамку аватара</strong>{!report.current && " · Рамка снята или заменена"}</p>}
            {reportKind === "wallpaper" && <p><strong>Жалоба на фон{report.target?.name ? " · " + report.target.name : ""}</strong></p>}
            {(junior || selectedKind || status === "all") && <p className="muted">{report.status === "resolved" ? "Решённая" : report.status === "dismissed" ? "Отклонённая" : "Открытая"}</p>}
            <div className="moderation-person">
              {report.reporter && (
                <Avatar
                  username={report.reporter.username}
                  displayName={report.reporter.displayName}
                  url={report.reporter.avatarUrl}
                  frame={report.reporter.avatarFrame}
                    trackOnline
                  size={36}
                />
              )}
              <div>
                <span className="muted">Заявитель</span>
                <p>
                  {report.reporter?.displayName || report.reporter?.username || "Аккаунт удалён"}
                </p>
              </div>
            </div>
            {report.details && <p>{report.details}</p>}
            <aside
              className="repost-card"
              aria-label={
                reportKind === "post"
                  ? "Запись в жалобе"
                  : reportKind === "comment"
                    ? "Комментарий в жалобе"
                    : reportKind === "frame" ? "Рамка в жалобе" : "Фон в жалобе"
              }
            >
              {report.author && (
                <div className="repost-card__header">
                  <Avatar
                    username={report.author.username}
                    displayName={report.author.displayName}
                    url={report.author.avatarUrl}
                    frame={reportKind === "frame" && !report.current ? null : report.author.avatarFrame}
                    preview={reportKind === "frame"}
                    trackOnline
                    size={reportKind === "frame" ? 72 : 36}
                  />
                  <div>
                    {authorsCanBeModerated ? <button className="link-btn" onClick={() => openUser(report.author!)}>
                      {report.author.displayName || report.author.username}
                    </button> : <strong>{report.author.displayName || report.author.username}</strong>}
                    <span className="repost-card__date muted">
                      {reportKind === "post"
                        ? "Запись"
                        : reportKind === "comment"
                          ? "Комментарий"
                          : reportKind === "frame" ? "Рамка аватара" : "Фон"}
                      {report.target?.createdAt &&
                        " · " + new Date(report.target.createdAt).toLocaleString("ru-RU")}
                    </span>
                  </div>
                </div>
              )}
              {reportKind !== "frame" && reportKind !== "wallpaper" && (!report.target?.poll || report.target.content) && <p className="post-body">
                <LinkedText text={report.target?.content || report.snapshot?.content || "Текст недоступен"} />
              </p>}
              {report.target?.poll && <PollContent poll={report.target.poll} />}
              {report.canOpenPost && <Link to={`/posts/${report.post}`}>Открыть запись</Link>}
              {contentState !== "published" && reportKind === "wallpaper" && report.target?.imageUrl && <ModeratedImages postId={report.post} kind="wallpaper" count={1} reportId={junior ? report._id : undefined} />}
              {contentState === "published" &&
                Boolean(report.target?.imageUrls?.length || report.target?.imageUrl) && (
                  <ImageGallery
                    images={
                      report.target?.imageUrls?.length
                        ? report.target.imageUrls
                        : [report.target!.imageUrl!]
                    }
                    alt="Вложение в жалобе"
                  />
                )}
            </aside>
            {report.decision && <p>Решение · {report.decision}</p>}

          </article>
        );
      })}
      {!selectedKind && <Pager cursor={cursor} next={queue.data?.nextCursor} setCursor={setCursor} />}
    </>
  );
}

function Content({ send, previewId, previewKind = "post", review = false }: { send?: Send; previewId?: string; previewKind?: Kind; review?: boolean }) {
  const { user } = useAuth();
  const canModerate = Boolean(user?.role === "moderator" || user?.role === "admin");
  const [kind, setKind] = useState<Kind | "all">("all");
  const [target, setTarget] = useState("");
  const [cursor, setCursor] = useState<string>();
  const contents = useQuery({
    queryKey: ["moderation", "content", user?.id, user?.role, previewId, previewKind, review, kind, target, cursor],
    queryFn: ({ signal }) =>
      api<Page<NonNullable<Report["target"]> & { kind: Kind; author?: Person; musicAttachments?: MusicAttachmentDTO[]; canPinPost?: boolean; hiddenReason?: string; hiddenBy?: Pick<Person, "username" | "displayName">; reviewEventId?: string }>>(
        withQuery("/moderation/content", previewId ? { kind: previewKind, target: previewId } : review ? { review: "pending", cursor } : { kind, target: target || undefined, cursor }),
        { signal },
      ),
    refetchOnMount: previewId || review ? "always" : undefined,
    refetchOnWindowFocus: review,
  });
  const refreshingPreview = Boolean(previewId && contents.isFetching);
  const items = refreshingPreview || contents.isError ? undefined : contents.data?.items;
  return (
    <>
      {!previewId && !review && <form
        className="card moderation-card"
        onSubmit={(event) => {
          event.preventDefault();
          setTarget(String(new FormData(event.currentTarget).get("target")).trim());
          setCursor(undefined);
        }}
      >
        <label>
          Тип материала{" "}
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as Kind | "all");
              setCursor(undefined);
            }}
          >
            <option value="all">Все материалы</option>
            <option value="post">Записи</option>
            <option value="comment">Комментарии</option>
            <option value="wallpaper">Фоны</option>
          </select>
        </label>
        <label>
          ID материала <input name="target" pattern="[a-fA-F0-9]{24}" />
        </label>
        <div className="moderation-buttons">
          <button className="btn">Найти</button>
        </div>
      </form>}
      {contents.error && (
        <p className="error" role="alert">
          {contents.error.message}
        </p>
      )}
      {(contents.isLoading || refreshingPreview) && <p>Загрузка…</p>}
      {items?.length === 0 && <p>{previewId ? "Материал недоступен для просмотра." : review ? "Нет материалов, ожидающих проверки." : "Материалы не найдены."}</p>}
      {items?.map((item) => {
        const path = "/moderation/content/" + item.kind + "/" + item._id;
        const state = item.moderationState ?? "published";
        const pending = state === "hidden" && item.moderationReviewPending;
        const reviewEventId = item.reviewEventId;
        return (
          <article key={item._id} className="card moderation-card">
            <strong>{pending ? "Ожидает проверки" : states[state]}</strong>
            {item.hiddenReason && <p>Причина скрытия · {item.hiddenReason}</p>}
            {pending && canModerate && <p>Скрыл · {item.hiddenBy ? (
              <Link to={`/u/${encodeURIComponent(item.hiddenBy.username)}`}>{item.hiddenBy.displayName || `@${item.hiddenBy.username}`}</Link>
            ) : "Аккаунт недоступен"}</p>}
            {state === "removed" && !item.purgedAt && <p>Материал удалён по прежним правилам и его содержимое сохранено. Чтобы удалить содержимое безвозвратно, нажмите «Удалить».</p>}
            {item.deletionPending && <p className="error">Удаление не завершено. Повторите действие.</p>}
            <span className="muted">
              {item.kind === "post" ? "Запись" : item.kind === "comment" ? "Комментарий" : "Фон"}
              {item.createdAt && " · " + new Date(item.createdAt).toLocaleString("ru-RU")}
            </span>
            {item.author && (
              <div className="moderation-person">
                <Avatar
                  username={item.author.username}
                  displayName={item.author.displayName}
                  url={item.author.avatarUrl}
                  frame={item.author.avatarFrame}
                    trackOnline
                  size={36}
                />
                <span>{review && "Автор · "}{canModerate ? (
                  <Link to={`/u/${encodeURIComponent(item.author.username)}`}>{item.author.displayName || item.author.username}</Link>
                ) : item.author.displayName || item.author.username}</span>
              </div>
            )}
            {review && !item.author && <p>Автор · Аккаунт недоступен</p>}
            {item.content && <p><LinkedText text={item.content} /></p>}
            {item.poll && <PollContent poll={item.poll} />}
            {item.kind === "wallpaper" && item.name && <p>{item.name}</p>}
            {item.kind === "wallpaper" && item.imageUrl && <ModeratedImages postId={item._id} kind="wallpaper" count={1} />}
            {item.kind !== "wallpaper" && Boolean(item.imageUrls?.length || item.imageUrl) && (
              <ModeratedImages postId={item._id} kind={item.kind} count={item.imageUrls?.length || 1} />
            )}
            {item.musicAttachments && item.musicAttachments.length > 0 && (
              <MusicAttachments attachments={item.musicAttachments} source={"moderation:" + item._id} />
            )}
            {!item.content && !item.name && !item.imageUrls?.length && !item.imageUrl && !item.musicAttachments?.length && !item.poll && (
              <p className="muted">Содержимое недоступно.</p>
            )}
            {canModerate && send && <div className="moderation-buttons">
              {item.canPinPost && <FeedPinButton postId={item._id} />}
              {(state === "published" || pending) && (!review || reviewEventId) &&
                (item.kind !== "wallpaper" || (item.author && wallpaperHideAuthorRoles(user?.role).includes(item.author.role ?? "user"))) && (
                <ActionForm
                  label={pending ? "Подтвердить скрытие" : "Скрыть"}
                  reasonKind="violation"
                  onAction={(reason) => send(path, { state: "hidden", reason, reviewEventId })}
                />
              )}
              {!review && (state === "published" || state === "hidden" || (state === "removed" && (!item.purgedAt || item.deletionPending))) && (
                <ActionForm
                  label="Удалить"
                  reasonKind="violation"
                  onAction={(reason) => send(path, { state: "removed", reason })}
                />
              )}
              {state === "hidden" && (!review || reviewEventId) && (
                <ActionForm
                  label="Восстановить"
                  reasonKind="restore"
                  onAction={(reason) => send(path, { state: "published", reason, reviewEventId })}
                />
              )}
            </div>}
          </article>
        );
      })}
      {!previewId && <Pager cursor={cursor} next={contents.data?.nextCursor} setCursor={setCursor} />}
    </>
  );
}

export default function ModerationPage() {
  const { user, setUser, isCurrentAccount } = useAuth();
  const [params, setParams] = useSearchParams();
  const cache = useQueryClient();
  const [section, setSection] = useState("Жалобы");
  useEffect(() => {
    if (params.has("report")) setSection("Жалобы");
  }, [params]);
  const [search, setSearch] = useState("");
  const [cursor, setCursor] = useState<string>();
  const [selected, setSelected] = useState<Person>();
  const staff = canAccessModeration(user?.role);
  const junior = user?.role === "juniorModerator";
  const review = !junior && params.get("tab") === "review";
  const users = useQuery({
    queryKey: ["moderation", "users", search, cursor, junior],
    queryFn: () => api<Page<User>>(withQuery("/moderation/users", { q: search, cursor })),
    enabled: staff && !review && section === "Пользователи" && !selected,
  });
  const detail = useQuery({
    queryKey: ["moderation", "user", selected?._id, junior],
    queryFn: () => api<User>("/moderation/users/" + selected?._id),
    enabled: staff && !review && section === "Пользователи" && Boolean(selected),
  });
  const send: Send = async (path, body, method = "POST") => {
    await api(path, { method, body });
    await cache.invalidateQueries();
  };
  if (!staff || !user) return <Navigate to="/" replace />;
  const sections = junior ? ["Жалобы", "Пользователи", "Журнал"] : ["Жалобы", "На проверке", "Пользователи", "Контент", "Журнал", "Игры", "Значки"];
  if (user.role === "admin") sections.push("Адреса групп", "Регистрация", "Тестовый доступ", "Дневник", "Тексты", "Лимиты", "Сбор");
  const currentSection = review ? "На проверке" : sections.includes(section) ? section : "Жалобы";
  return (
    <section className="moderation">
      <div className="moderation-page-header">
        <h1 className="page-title">Панель модерации</h1>
        <ModerationHelp junior={junior} />
      </div>
      <nav className="tabs feed-tabs moderation-tabs" aria-label="Панель модерации">
        {sections.map((name) => (
          <button
            key={name}
            className={"tab" + (currentSection === name ? " active" : "")}
            aria-pressed={currentSection === name}
            onClick={() => {
              setSelected(undefined);
              if (name === "На проверке") {
                setSection("Жалобы");
                setParams({ tab: "review" });
                return;
              }
              if (params.get("tab") === "review") setParams({});
              setSection(name);
              if (name === "Жалобы") {
                if (params.has("report")) setParams({});
                void cache.invalidateQueries({ queryKey: ["moderation", "reports"] });
                void cache.invalidateQueries({ queryKey: ["moderation", "report"] });
              }
            }}
          >
            {name}
          </button>
        ))}
      </nav>
      {currentSection === "Жалобы" && (
        <Reports
          send={send}
          junior={junior}
          openUser={(account) => {
            setSelected(account);
            setSection("Пользователи");
          }}
        />
      )}
      {currentSection === "Журнал" && <HistoryList send={send} />}
      {currentSection === "Значки" && <BadgeSettingsPanel key={user.id} viewer={user.id} />}
      {currentSection === "Игры" && <GameCatalogSettings key={user.id} />}
      {currentSection === "Адреса групп" && user.role === "admin" && <CommunityAddresses key={user.id} />}
      {currentSection === "Регистрация" && user.role === "admin" && <RegistrationSettings />}
      {currentSection === "Тестовый доступ" && user.role === "admin" && <TestGateSettings />}
      {currentSection === "Лимиты" && user.role === "admin" && <RateLimitSettings />}
      {currentSection === "Сбор" && user.role === "admin" && <FundraiserSettings />}
      {currentSection === "Дневник" && user.role === "admin" && <DevelopmentWidgetSettings />}
      {currentSection === "Тексты" && user.role === "admin" && <><SiteContentSettings /><SiteTeamSettings /></>}
      {currentSection === "Контент" && <Content send={send} />}
      {review && <Content send={send} review />}
      {currentSection === "Пользователи" &&
        (selected ? (
          <>
            <button className="btn btn-outline" onClick={() => setSelected(undefined)}>
              К списку пользователей
            </button>
            {detail.error && (
              <p role="alert" className="error">
                {detail.error.message}
              </p>
            )}
            {detail.isLoading && <p>Загрузка…</p>}
            {detail.data && (
              <article className="card moderation-card">
                <div className="moderation-person">
                  <Avatar
                    username={detail.data.username}
                    displayName={detail.data.displayName}
                    url={detail.data.avatarUrl}
                    frame={detail.data.avatarFrame}
                      trackOnline
                    size={44}
                  />
                  <strong>
                    {detail.data.displayName || detail.data.username} · @{detail.data.username}
                  </strong>
                </div>
                <p>
                  {{ admin: "Администратор", moderator: "Модератор", juniorModerator: "Младший модератор", user: "Пользователь" }[detail.data.role ?? "user"]}
                </p>
                {user.role === "admin" && (
                  <PublicAddressForm key={selected._id} value={detail.data.username} label="ID профиля" onSave={async (previous, username) => {
                    const result = await api<{ username: string }>(`/admin/users/${selected._id}/username`, {
                      method: "PATCH", body: { previous, username },
                    });
                    if (user.id === selected._id && isCurrentAccount(user.id)) setUser({ ...user, username: result.username });
                    void cache.invalidateQueries();
                  }} />
                )}
                {(
                  [
                    ["Блокировка", detail.data.accountRestriction],
                    ["Запрет публикаций", detail.data.publishingRestriction],
                  ] as const
                ).map(
                  ([name, restriction]) =>
                    restriction && (
                      <p key={name}>
                        {name} · {restriction.reason} ·{" "}
                        {restriction.until
                          ? new Date(restriction.until).toLocaleString("ru-RU")
                          : "Бессрочно"}
                      </p>
                    ),
                )}
                {detail.data.warnings?.map((warning) => (
                  <div className="moderation-warning" key={warning._id}>
                    <p><strong>Предупреждение</strong> · {warning.reason} · {new Date(warning.time).toLocaleString("ru-RU")}</p>
                    {user.id !== detail.data!._id && detail.data!.role !== "admin" &&
                      (user.role === "admin" || detail.data!.role !== "moderator") && (
                      <ActionForm label="Снять предупреждение" reasonKind="restore"
                        onAction={(reason) => send("/moderation/users/" + detail.data!._id + "/warnings/" + warning._id + "/lift", { reason })} />
                    )}
                  </div>
                ))}
                {!junior && <div className="moderation-buttons">
                  <UserBadgeButton key={user.id + ":" + detail.data._id} viewer={user.id} person={detail.data} />
                </div>}
                <UserActions
                  target={detail.data}
                  role={user.role}
                  self={user.id}
                  send={send}
                />
              </article>
            )}
            {!junior && <>
              <h2>История наказаний</h2>
              <HistoryList key={selected._id} user={selected._id} />
            </>}
          </>
        ) : (
          <>
            <form
              className="moderation-buttons"
              onSubmit={(event) => {
                event.preventDefault();
                setSearch(String(new FormData(event.currentTarget).get("search")));
                setCursor(undefined);
              }}
            >
              <label>
                Имя или ID профиля <input name="search" maxLength={75} defaultValue={search} />
              </label>
              <button className="btn">Найти</button>
            </form>
            {users.error && (
              <p role="alert" className="error">
                {users.error.message}
              </p>
            )}
            {users.isLoading && <p>Загрузка…</p>}
            {users.data?.items.length === 0 && <p>Пользователи не найдены.</p>}
            {users.data?.items.map((account) => (
              <article className="card moderation-card" key={account._id}>
                <div className="moderation-person">
                  <Avatar
                    username={account.username}
                    displayName={account.displayName}
                    url={account.avatarUrl}
                    frame={account.avatarFrame}
                      trackOnline
                    size={40}
                  />
                  <button className="link-btn" onClick={() => setSelected(account)}>
                    {account.displayName || account.username} · @{account.username}
                  </button>
                </div>
                {user.role === "admin" && <p>Внутренний ID <code>{account._id}</code></p>}
                {account.accountRestriction && <p>Аккаунт заблокирован</p>}
                {account.publishingRestriction && <p>Публикации запрещены</p>}
              </article>
            ))}
            <Pager cursor={cursor} next={users.data?.nextCursor} setCursor={setCursor} />
          </>
        ))}
    </section>
  );
}
