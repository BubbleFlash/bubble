import { useId, useLayoutEffect, useRef, useState } from "react";
import type { BadgeSettings, ProfileBadge } from "@commune/shared";
import { useDialogBackdrop } from "../hooks/useDialogBackdrop";
import AeroDialogTitlebar from "./AeroDialogTitlebar";
import BadgeIcon from "./BadgeIcon";

export function ProfileBadges({ badges }: { badges: ProfileBadge[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const titleId = useId();
  const close = () => dialog.current?.close();
  const backdrop = useDialogBackdrop(close);
  if (!badges.length) return null;
  const open = () => {
    setExpanded(true);
    dialog.current?.showModal();
  };
  return <div className="profile-badges">
    {badges.slice(0, 6).map(badge => <BadgeIcon key={badge.id} badge={badge} />)}
    {badges.length > 6 && <button type="button" onClick={open} aria-label="Все значки">+{badges.length - 6}</button>}
    <dialog ref={dialog} onClose={() => setExpanded(false)} className="aero-dialog-frame" aria-labelledby={titleId} {...backdrop}>
      <AeroDialogTitlebar title="Значки профиля" titleId={titleId} closeLabel="Закрыть значки" onClose={close} />
      <div className="aero-dialog-frame__body badge-list">
        {expanded && badges.map(badge => <div className="badge-line" key={badge.id}>
          <BadgeIcon badge={badge} tooltip={false} /><span>{badge.caption}</span>
        </div>)}
      </div>
    </dialog>
  </div>;
}

export function BadgeEditor({ badges, value, onChange }: {
  badges: ProfileBadge[];
  value: BadgeSettings;
  onChange: (value: BadgeSettings) => void;
}) {
  const hidden = new Set(value.hidden);
  return <fieldset className="badge-editor">
    <legend>Значки</legend>
    <NicknameBadgeSelect badges={badges} selected={value.nickname} onChange={nickname => onChange({ ...value, nickname })} />
    <strong>Показывать в профиле</strong>
    <div className="badge-list">
      {badges.map(badge => <label className="badge-line" key={badge.id}>
        <input type="checkbox" className="aero-checkbox" checked={!hidden.has(badge.id)}
          onChange={event => {
            if (event.target.checked) hidden.delete(badge.id);
            else hidden.add(badge.id);
            onChange({ ...value, hidden: [...hidden] });
          }} />
        <BadgeIcon badge={badge} tooltip={false} /><span>{badge.caption}</span>
      </label>)}
    </div>
  </fieldset>;
}

function NicknameBadgeSelect({ badges, selected, onChange }: {
  badges: ProfileBadge[];
  selected: string | null;
  onChange: (id: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const title = useId();
  const options = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const button = trigger.current;
    const list = menu.current;
    if (!open || !button || !list) return;
    const viewport = window.visualViewport;
    const position = () => {
      const bounds = button.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const height = viewport?.height ?? window.innerHeight;
      const spaceAbove = bounds.top - top - 12;
      const spaceBelow = top + height - bounds.bottom - 12;
      const desired = Math.min(height * .3, list.scrollHeight + 2);
      const above = desired > spaceBelow && spaceAbove > spaceBelow;
      list.toggleAttribute("data-above", above);
      list.style.maxHeight = Math.max(0, Math.min(desired, above ? spaceAbove : spaceBelow)) + "px";
    };
    const dismissOutside = (event: PointerEvent) => {
      if (!button.contains(event.target as Node) && !list.contains(event.target as Node)) setOpen(false);
    };
    position();
    document.addEventListener("pointerdown", dismissOutside, true);
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    viewport?.addEventListener("resize", position);
    viewport?.addEventListener("scroll", position);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
      viewport?.removeEventListener("resize", position);
      viewport?.removeEventListener("scroll", position);
    };
  }, [open, badges]);
  const current = badges.find(badge => badge.id === selected);
  const select = (id: string | null) => {
    onChange(id);
    setOpen(false);
    trigger.current?.focus();
  };
  return <div className="badge-select" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={event => {
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }
  }}>
    <span id={title}>Справа от ника</span>
    <div className="badge-select-control">
      <button type="button" ref={trigger} className="btn btn-outline badge-select-trigger"
        onClick={() => setOpen(previous => !previous)} aria-labelledby={title + " " + options + "-value"} aria-expanded={open} aria-controls={open ? options : undefined}>
        <BadgeIcon badge={current} tooltip={false} />
        <span id={options + "-value"}>{current?.caption ?? "Без значка"}</span><span aria-hidden="true">▾</span>
      </button>
      {open && <div ref={menu} className="badge-select-options" id={options} role="group" aria-labelledby={title}>
        <button type="button" className="badge-select-option" aria-pressed={!current} onClick={() => select(null)}>Без значка</button>
        {badges.map(badge => <button key={badge.id} type="button" className="badge-select-option"
          aria-pressed={badge.id === selected} onClick={() => select(badge.id)}>
          <BadgeIcon badge={badge} tooltip={false} /><span>{badge.caption}</span>
        </button>)}
      </div>}
    </div>
  </div>;
}
