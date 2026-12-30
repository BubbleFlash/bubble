import { useLayoutEffect, useRef, useState } from "react";
import Icon from "./Icon";
import { useGrowingTextarea } from "../hooks/useGrowingTextarea";
import { PROFILE_EXTRA_LIMIT, profileFields, normalizeProfileFields, profileRelationships, socialHosts, type ProfileDetails } from "@commune/shared";

const interests = [
  ["interests", "О моих интересах", null],
  ["music", "Музыка", "music"], ["games", "Игры", "games"],
  ["films", "Фильмы", "movie"], ["series", "ТВ-шоу", "tv"],
  ["books", "Книги", "book"], ["anime", "Аниме", "sparkle"],
  ["quotes", "Любимые цитаты", "quote"], ["other", "Другие предпочтения", "heart"],
] as const;
type EditorProps = { value: ProfileDetails; onChange: (value: ProfileDetails) => void };
type Extra = NonNullable<ProfileDetails["extra"]>[number];
type ProfileLink = ProfileDetails["links"][number];

function linkName(link: ProfileLink, url: URL) {
  if (link.label) return link.label;
  const segments = url.pathname.split("/").filter(Boolean);
  const handle = link.service === "YouTube" && ["c", "channel", "user"].includes(segments[0]!)
    ? segments[1] : segments[0];
  try { return decodeURIComponent(handle || link.service); } catch { return link.service; }
}

function SiteIcon({ service, hostname }: { service: ProfileLink["service"]; hostname?: string }) {
  const [failed, setFailed] = useState(false);
  if (service === "site") return failed || !hostname ? <span aria-hidden="true">🌐</span> :
    <img width="20" height="20" alt="" referrerPolicy="no-referrer" loading="lazy"
      src={"https://icons.duckduckgo.com/ip3/" + encodeURIComponent(hostname) + ".ico"}
      onError={() => setFailed(true)} />;
  const icon = {
    Telegram: <><circle cx="12" cy="12" r="12" fill="#229ed9"/><path d="M4 11.6 20 5l-3 15-6-4.5 6-7-8 6z"/></>,
    YouTube: <><rect y="4" width="24" height="16" rx="5" fill="#e00"/><path d="M10 8v8l6-4z"/></>,
    Twitch: <><path d="M3 1h20v14l-6 6h-5l-4 3v-3H1V5z" fill="#8541f6"/><path d="M5 3h16v11l-4 4h-5l-3 2v-2H5z"/><path stroke="#8541f6" strokeWidth="2" d="M12 7v6m5-6v6"/></>,
    TikTok: <><rect width="24" height="24" rx="5" fill="#111"/><path d="M12 4h3q.5 4 5 4v3q-3 0-5-2v6a5.5 5.5 0 1 1-7-5v3a2.6 2.6 0 1 0 4 2z"/></>,
    VK: <><rect width="24" height="24" rx="6" fill="#07f"/><path d="M2 7h3q1 6 5 7V7h3v5q4-1 5-5h3q-1 4-5 6 4 1 6 5h-4q-2-3-5-4v4Q4 18 2 7"/></>,
  };
  return <svg viewBox="0 0 24 24" fill="white" width="20" height="20" aria-hidden="true">{icon[service]}</svg>;
}

type Row = [string, string | undefined];

function infoGroup(title: string, rows: Row[], children?: React.ReactNode) {
  const filled = rows.filter(([, text]) => text?.trim());
  if (!filled.length && !children) return null;
  return <section>
    <h3>{title}</h3>
    {filled.length > 0 && <dl>{filled.map(([label, text], index) =>
      <div key={index}><dt>{label}:</dt><dd>{text}</dd></div>)}</dl>}
    {children}
  </section>;
}

function formatBirthday(birthday: ProfileDetails["birthday"]) {
  if (!birthday) return;
  const { date, showYear } = birthday;
  // A leap year lets us format 29 February even if the API omitted the year.
  const iso = showYear ? date : "2000-" + date.slice(-5);
  return new Date(iso).toLocaleDateString("ru-RU", {
    timeZone: "UTC", day: "numeric", month: "long", year: showYear ? "numeric" : undefined,
  });
}

type ProfileAboutProps = { bio: string; details?: ProfileDetails; createdAt: string };

export function ProfileAbout(props: ProfileAboutProps) {
  return <AboutSection title="О себе" summary={props.bio}><ProfileInfo {...props} /></AboutSection>;
}

function ProfileInfo({ bio, details, createdAt }: ProfileAboutProps) {
  const fields = normalizeProfileFields(details?.fields ?? {});
  const links = details?.links ?? [];
  const extraRows = (section: Extra["section"]): Row[] =>
    (details?.extra ?? []).filter(item => item.section === section).map(item => [item.label, item.text]);
  const basic = infoGroup("Основная информация", [
    [profileFields.pronoun, fields.pronoun], [profileFields.relationship, fields.relationship], ["День рождения", formatBirthday(details?.birthday)],
    ["Дата регистрации", new Date(createdAt).toLocaleDateString("ru-RU")],
  ]);
  const personal = infoGroup("Личная информация", [
    ...interests.map(([key]): Row => [profileFields[key], fields[key]]),
    ...extraRows("interests"), ["О себе", bio],
  ]);
  const contacts = infoGroup("Контактная информация", [
    [profileFields.city, fields.city], ...extraRows("contacts"),
  ], links.length > 0 && <ul>{links.map((link, index) => {
    const url = new URL(link.url);
    return <li key={index}><a href={link.url} title={link.url} target="_blank" rel="noopener noreferrer nofollow ugc">
      <SiteIcon service={link.service} hostname={url.hostname} />
      <span>{linkName(link, url)}<small>{link.service === "site" ? "" : link.service + " · "}{url.host}</small></span>
    </a></li>;
  })}</ul>);
  return <>{basic}{contacts}{personal}</>;
}

export function AboutSection({ title, summary, children }: { title: string; summary: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return <div className="profile-about">
    <button className="profile-about-toggle" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      <i aria-hidden="true">i</i><strong>{title}</strong>
      {!open && <span>{summary}</span>}
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 6l5 5 5-5" stroke="currentColor" strokeWidth="2" fill="none"/></svg>
    </button>
    {open && <div className="profile-expanded">{children}</div>}
  </div>;
}

export function ProfileBasics({ value, onChange }: EditorProps) {
  const relationship = value.fields.relationship ?? "";
  const birthday = value.birthday;
  return <>
    <label><span className="profile-field-label"><Icon name="user" size={15} />Местоимение</span>
      <select value={value.fields.pronoun ?? ""} onChange={event => {
        const fields = normalizeProfileFields({ ...value.fields, pronoun: event.target.value });
        onChange({ ...value, fields });
      }}>
        <option value="">Не выбрано</option>
        <option>Он</option>
        <option>Она</option>
      </select>
    </label>
    <label><span className="profile-field-label"><Icon name="heart" size={15} />Семейное положение</span>
      <select value={relationship} onChange={event => {
        const fields = { ...value.fields };
        if (event.target.value) fields.relationship = event.target.value;
        else delete fields.relationship;
        onChange({ ...value, fields });
      }}>
        <option value="">Не выбрано</option>
        {profileRelationships(value.fields.pronoun).map(item => <option key={item}>{item}</option>)}
      </select>
    </label>
    <label><span className="profile-field-label"><Icon name="calendar" size={15} />День рождения</span>
      <input type="date" value={birthday?.date ?? ""} max={new Date().toISOString().slice(0, 10)}
        onChange={event => onChange({ ...value, birthday: event.target.value
          ? { date: event.target.value, showYear: birthday?.showYear ?? false } : undefined })} />
    </label>
    <label><span className="profile-field-label"><Icon name="eye" size={15} />Показывать в профиле</span>
      <select disabled={!birthday} value={birthday?.showYear ? "full" : "short"}
        onChange={event => birthday && onChange({ ...value, birthday: { ...birthday, showYear: event.target.value === "full" } })}>
        <option value="short">Только день и месяц</option>
        <option value="full">Полную дату рождения</option>
      </select>
    </label>
  </>;
}

export function ProfileTextarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useGrowingTextarea(ref, props.value);
  return <textarea {...props} ref={ref} />;
}

export function ProfileInterests({ value, onChange }: EditorProps) {
  return <div className="profile-interests">
    {interests.map(([key, title, icon]) =>
      <label key={key} className={["interests", "quotes", "other"].includes(key) ? "profile-field-wide" : undefined}>
        <span className="profile-field-label">{icon && <Icon name={icon} size={15} />}{title}</span>
        <ProfileTextarea rows={1} maxLength={300} value={value.fields[key] ?? ""}
          onChange={event => onChange({ ...value, fields: { ...value.fields, [key]: event.target.value } })} />
      </label>)}
  </div>;
}

export function ProfileExtra({ value, onChange }: EditorProps) {
  const items = value.extra ?? [];
  const set = (extra: Extra[]) => onChange({ ...value, extra: extra.length ? extra : undefined });
  const update = (index: number, patch: Partial<Extra>) =>
    set(items.map((item, i) => i === index ? { ...item, ...patch } : item));
  return <div className="profile-extra">
    <strong className="profile-extra-title">Дополнительная информация<small>{items.length} из {PROFILE_EXTRA_LIMIT}</small></strong>
    {items.map((item, i) => <div key={i} className="profile-extra-row">
      <label>Название<input value={item.label} maxLength={60} onChange={e => update(i, { label: e.target.value })} /></label>
      <label>Отображение<select value={item.section}
        onChange={e => update(i, { section: e.target.value as Extra["section"] })}>
        <option value="interests">В интересах</option>
        <option value="contacts">В контактах</option>
      </select></label>
      <button className="profile-remove" type="button" aria-label={"Удалить поле " + (i + 1)}
        onClick={() => set(items.filter((_, n) => n !== i))}><Icon name="trash" size={16} /></button>
      <label>Текст<ProfileTextarea rows={2} maxLength={300} value={item.text} onChange={e => update(i, { text: e.target.value })} /></label>
    </div>)}
    {items.length < PROFILE_EXTRA_LIMIT && <button className="profile-add" type="button"
      onClick={() => set([...items, { label: "", text: "", section: "interests" }])}><Icon name="plus" size={16} />Добавить поле</button>}
  </div>;
}

function ServiceIcon({ service }: { service: ProfileLink["service"] }) {
  if (service === "site") return <Icon name="globe" size={16} />;
  if (service === "Telegram") return <Icon name="send" size={16} style={{ color: "#159bd7" }} />;
  if (service === "YouTube") return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#e11d48" strokeWidth="1.7" aria-hidden="true">
    <rect x="1" y="5" width="22" height="14" rx="4" /><path d="M10 9v6l5-3z" fill="#e11d48" />
  </svg>;
  return <SiteIcon service={service} />;
}

export function ProfileContacts({ value, onChange }: EditorProps) {
  const setLinks = (links: ProfileLink[]) => onChange({ ...value, links });
  const update = (index: number, patch: Partial<ProfileLink>) =>
    setLinks(value.links.map((link, i) => i === index ? { ...link, ...patch } : link));
  const lastAddress = useRef<HTMLInputElement>(null);
  const count = value.links.length;
  const previousCount = useRef(count);
  useLayoutEffect(() => {
    if (count > previousCount.current) lastAddress.current?.focus();
    previousCount.current = count;
  }, [count]);

  return <div className="profile-links-editor">
    <label><span className="profile-field-label"><Icon name="location" size={15} />Город</span>
      <input maxLength={300} value={value.fields.city ?? ""}
        onChange={event => onChange({ ...value, fields: { ...value.fields, city: event.target.value } })} />
    </label>
    <strong>Ссылки</strong>
    {value.links.map((link, index) => <div className="profile-link-row" key={index}>
      <div className="profile-link-header">
        <label className="profile-link-service">
          <ServiceIcon service={link.service} />
          <span aria-hidden="true">{link.service === "site" ? "Другой сайт" : link.service}</span>
          <Icon name="chevron-down" size={14} />
          <select aria-label="Площадка" value={link.service}
            onChange={e => update(index, { service: e.target.value as ProfileLink["service"] })}>
            {Object.keys(socialHosts).map(service => <option key={service}>{service}</option>)}
            <option value="site">Другой сайт</option>
          </select>
        </label>
        <button type="button" className="profile-remove" aria-label={"Удалить ссылку " + (index + 1)}
          onClick={() => setLinks(value.links.filter((_, i) => i !== index))}><Icon name="trash" size={16} /></button>
      </div>
      <input ref={index === count - 1 ? lastAddress : undefined} type="url" aria-label="Адрес ссылки" placeholder="https://"
        spellCheck={false} value={link.url} required maxLength={2048} onChange={e => update(index, { url: e.target.value })} />
      <input aria-label={link.service === "site" ? "Подпись ссылки" : "Название канала или имя"}
        placeholder={link.service === "site" ? "Подпись ссылки" : "Имя из ссылки"} required={link.service === "site"}
        value={link.label ?? ""} maxLength={80} onChange={e => update(index, { label: e.target.value })} />
    </div>)}
    {count < 10 && <button className="profile-add" type="button"
      onClick={() => setLinks([...value.links, { service: "Telegram", url: "" }])}>
      <Icon name="plus" size={16} />Добавить ссылку
    </button>}
  </div>;
}
