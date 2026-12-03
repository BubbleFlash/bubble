import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  SITE_TEAM_CONTRIBUTION_MAX_LENGTH,
  SITE_TEAM_DEFAULT_NOTE,
  SITE_TEAM_NOTE_MAX_LENGTH,
  SITE_TEAM_DEFAULT_ORDER,
  SITE_TEAM_DEFAULT_TITLES,
  usernameSchema,
  type SiteTeamEditorParticipant,
  type SiteTeamGroup,
  type SiteTeamLayout,
  type SiteTeamSettingsDTO,
} from "@commune/shared";
import { api, ApiError } from "../lib/api";
import Icon, { type IconName } from "./Icon";

type Draft = SiteTeamLayout & { participants: SiteTeamEditorParticipant[] };

function category(row: SiteTeamEditorParticipant, fallback: SiteTeamGroup) {
  return row.primaryRole ?? row.automaticRole ?? fallback;
}

function Action({ label, icon, disabled, onClick }: {
  label: string;
  icon: IconName;
  disabled?: boolean;
  onClick: () => void;
}) {
  return <button type="button" className="btn btn-outline site-team-icon" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
    <Icon name={icon} size={17} />
  </button>;
}

export default function SiteTeamSettings() {
  const cache = useQueryClient();
  const query = useQuery({ queryKey: ["admin", "site-team"], queryFn: () => api<SiteTeamSettingsDTO>("/admin/site-team") });
  const [draft, setDraft] = useState<Draft>();
  const [username, setUsername] = useState("");
  const [newCategory, setNewCategory] = useState<SiteTeamGroup>("developers");
  const [addError, setAddError] = useState("");
  const current = draft ?? (query.data && {
    order: query.data.order ?? SITE_TEAM_DEFAULT_ORDER,
    titles: query.data.titles ?? SITE_TEAM_DEFAULT_TITLES,
    note: query.data.note ?? SITE_TEAM_DEFAULT_NOTE,
    participants: query.data.participants ?? [],
  });
  const save = useMutation({
    mutationFn: ({ order, titles, note, participants }: Draft) => api<SiteTeamSettingsDTO>("/admin/site-team", {
      method: "PUT",
      body: { order, titles, note, participants: participants.map(({ accountId, username, primaryRole, additionalRoles, contribution, hidden }) => ({
        accountId, username, primaryRole, additionalRoles, contribution, hidden,
      })) },
    }),
    onSuccess: (settings) => {
      cache.setQueryData(["admin", "site-team"], settings);
      setDraft(undefined);
      void cache.invalidateQueries({ queryKey: ["site-team"] });
    },
  });
  const edit = (next: Draft) => {
    setDraft(next);
    save.reset();
  };
  if (!current) return <section className="card moderation-action">
    <h2>Команда проекта</h2>
    {query.isError ? <p className="error" role="alert">Не удалось загрузить команду.</p> : <p role="status">Загрузка…</p>}
  </section>;

  const fallback = current.order[0] ?? "developers";
  const updateParticipant = (index: number, patch: Partial<SiteTeamEditorParticipant>) => {
    const participants = current.participants.map((row, position) => position === index ? { ...row, ...patch } : row);
    edit({ ...current, participants });
  };
  const moveParticipant = (index: number, next: number) => {
    const participants = [...current.participants];
    [participants[index], participants[next]] = [participants[next]!, participants[index]!];
    edit({ ...current, participants });
  };
  const moveCategory = (index: number, next: number) => {
    const order = [...current.order];
    [order[index], order[next]] = [order[next]!, order[index]!];
    edit({ ...current, order });
  };
  const add = () => {
    const id = username.trim().replace(/^@/, "");
    if (!usernameSchema.safeParse(id).success) {
      setAddError("Введите ID профиля Bubble.");
      return;
    }
    if (current.participants.some((row) => row.username.toLowerCase() === id.toLowerCase())) {
      setAddError("Этот участник уже есть в списке.");
      return;
    }
    edit({
      ...current,
      participants: [...current.participants, {
        username: id, primaryRole: newCategory, additionalRoles: [], contribution: "", hidden: false,
      }],
    });
    setUsername("");
    setAddError("");
  };
  const error = save.error instanceof ApiError
    ? save.error.serverMessage ?? save.error.message
    : save.error?.message;

  return <section className="card moderation-action">
    <h2>Команда проекта</h2>
    <p>Роли команды отображаются на странице «О проекте». Системные права задаются в настройках модерации.</p>
    <form className="site-content-editor" onSubmit={(event) => {
      event.preventDefault();
      save.mutate(current);
    }}>
      <fieldset className="site-team-add" disabled={save.isPending}>
        <legend>Добавить участника</legend>
        <label>ID профиля<input value={username} maxLength={25} onChange={(event) => {
          setUsername(event.target.value);
          setAddError("");
        }} onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); add(); }
        }} /></label>
        <label>Категория<select value={newCategory} onChange={(event) => setNewCategory(event.target.value as SiteTeamGroup)}>
          {current.order.map((key) => <option key={key} value={key}>{current.titles[key]}</option>)}
        </select></label>
        <Action label="Добавить участника" icon="plus" onClick={add} />
        {addError && <p className="error" role="alert">{addError}</p>}
      </fieldset>
      {current.order.map((key, index) => {
        const label = SITE_TEAM_DEFAULT_TITLES[key];
        const positions = current.participants.flatMap((row, position) => category(row, fallback) === key ? [position] : []);
        return <fieldset key={key} className="moderation-action site-team-category" disabled={save.isPending}>
          <legend>{label}</legend>
          <div className="site-team-category__controls">
            <label>
              Название блока
              <input maxLength={80} required value={current.titles[key]} onChange={(event) =>
                edit({ ...current, titles: { ...current.titles, [key]: event.target.value } })
              } />
            </label>
            <div className="site-team-actions">
              <Action label={`Поднять блок «${label}»`} icon="chevron-up" disabled={index === 0} onClick={() => moveCategory(index, index - 1)} />
              <Action label={`Опустить блок «${label}»`} icon="chevron-down" disabled={index === current.order.length - 1} onClick={() => moveCategory(index, index + 1)} />
            </div>
          </div>
          {positions.map((position, rank) => {
            const row = current.participants[position]!;
            const identity = "@" + row.username;
            const primary = row.primaryRole ?? row.automaticRole;
            return <fieldset className="site-team-participant" key={row.accountId ?? row.username}>
              <legend>{identity}{row.hidden && " · скрыт"}</legend>
              <div className="site-team-actions">
                <Action label={`Поднять ${identity}`} icon="chevron-up" disabled={rank === 0} onClick={() => moveParticipant(position, positions[rank - 1]!)} />
                <Action label={`Опустить ${identity}`} icon="chevron-down" disabled={rank === positions.length - 1} onClick={() => moveParticipant(position, positions[rank + 1]!)} />
                <Action label={row.hidden ? `Показать ${identity}` : `Скрыть ${identity}`} icon={row.hidden ? "eye" : "eye-off"} onClick={() => updateParticipant(position, { hidden: !row.hidden })} />
                <Action label={`Удалить ${identity} из команды`} icon="trash" onClick={() => {
                  if (row.automaticRole) {
                    updateParticipant(position, { primaryRole: null, additionalRoles: [], contribution: "", hidden: true });
                  } else {
                    edit({ ...current, participants: current.participants.filter((_, index) => index !== position) });
                  }
                }} />
              </div>
              <label>Основная роль<select value={row.primaryRole ?? ""} onChange={(event) => {
                const primaryRole = (event.target.value || null) as SiteTeamGroup | null;
                updateParticipant(position, { primaryRole, additionalRoles: row.additionalRoles.filter((role) => role !== primaryRole) });
              }}>
                <option value="" disabled={!row.automaticRole}>{row.automaticRole ? `По роли сайта · ${current.titles[row.automaticRole]}` : "Выберите роль"}</option>
                {current.order.map((role) => <option key={role} value={role}>{current.titles[role]}</option>)}
              </select></label>
              <details className="site-team-extra">
                <summary>Дополнительные роли</summary>
                {row.automaticRole && row.automaticRole !== primary && <p>{current.titles[row.automaticRole]} · по роли сайта</p>}
                {current.order.filter((role) => role !== primary && role !== row.automaticRole).map((role) =>
                  <label key={role}><input type="checkbox" className="aero-checkbox" checked={row.additionalRoles.includes(role)} onChange={(event) =>
                    updateParticipant(position, { additionalRoles: event.target.checked
                      ? [...row.additionalRoles, role] : row.additionalRoles.filter((value) => value !== role) })
                  } />{current.titles[role]}</label>
                )}
              </details>
              <label>Вклад в проект<textarea rows={2} maxLength={SITE_TEAM_CONTRIBUTION_MAX_LENGTH} value={row.contribution} onChange={(event) =>
                updateParticipant(position, { contribution: event.target.value })
              } /></label>
            </fieldset>;
          })}
        </fieldset>;
      })}
      <label>
        Подпись под списком команды
        <textarea rows={3} maxLength={SITE_TEAM_NOTE_MAX_LENGTH} value={current.note} disabled={save.isPending}
          onChange={(event) => edit({ ...current, note: event.target.value })} />
      </label>
      <button className="btn" disabled={save.isPending}>{save.isPending ? "Сохранение…" : "Сохранить команду"}</button>
      {save.isSuccess && <p role="status">Команда сохранена.</p>}
      {save.isError && <p className="error" role="alert">{error}</p>}
    </form>
  </section>;
}
