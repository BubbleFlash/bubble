import { useLayoutEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ProfileBadge } from "@commune/shared";
import { API_BASE } from "../lib/api";
import "../styles/badges.css";

export default function BadgeIcon({ badge, tooltip = true }: { badge?: ProfileBadge; tooltip?: boolean }) {
  if (!badge) return null;
  const icon = <img className="badge-icon" loading="lazy" src={`${API_BASE}/badges/${badge.id}/icon`}
    alt={badge.caption} width={32} height={32} />;
  return tooltip ? <BadgeTooltip caption={badge.caption}>{icon}</BadgeTooltip> : icon;
}

function BadgeTooltip({ caption, children }: { caption: string; children: React.ReactNode }) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [retained, setRetained] = useState(false);
  const touch = useRef(false);

  useLayoutEffect(() => {
    if (open) {
      setRetained(true);
    } else if (retained) {
      if (!window.matchMedia("(prefers-reduced-motion: no-preference)").matches) {
        setRetained(false);
        return;
      }
      // Release the portal even if the opacity transition was interrupted.
      const timeout = window.setTimeout(() => setRetained(false), 130);
      return () => window.clearTimeout(timeout);
    }
  }, [open, retained]);

  useLayoutEffect(() => {
    const target = anchor.current;
    const tip = bubble.current;
    if (!open || !target || !tip) return;
    // The portal escapes clipped cards, so copy the active profile's theme from the anchor.
    const theme = getComputedStyle(target);
    for (const token of ["--aero-color-surface-solid", "--aero-color-border-strong", "--aero-color-text"]) {
      tip.style.setProperty(token, theme.getPropertyValue(token));
    }
    const position = () => {
      const bounds = target.getBoundingClientRect();
      const width = tip.offsetWidth;
      const center = bounds.left + bounds.width / 2;
      const left = Math.max(8, Math.min(center - width / 2, window.innerWidth - width - 8));
      tip.style.left = `${left}px`;
      tip.style.top = `${bounds.top - 9}px`;
      tip.style.setProperty("--badge-arrow", `${Math.max(14, Math.min(width - 14, center - left))}px`);
    };
    position();
    const outside = (event: PointerEvent) => {
      if (!target.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", closeOnEscape);
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [open, caption]);

  return <span className="badge-tooltip-anchor" ref={anchor} tabIndex={0}
    aria-label={caption} aria-describedby={open ? id : undefined}
    onPointerEnter={event => {
      if (event.pointerType === "mouse") setOpen(true);
    }}
    onPointerLeave={event => {
      if (event.pointerType === "mouse") setOpen(false);
    }}
    onPointerDown={event => { touch.current = event.pointerType !== "mouse"; }}
    onClick={event => {
      if (!touch.current) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(previous => !previous);
    }}
    onFocus={() => { if (!touch.current) setOpen(true); }}
    onBlur={() => setOpen(false)}>
    {children}
    {(open || retained) && createPortal(
      <span className="badge-tooltip" id={id} role="tooltip" ref={bubble}
        data-closing={!open || undefined} aria-hidden={!open || undefined}
        onTransitionEnd={event => {
          if (!open && event.target === event.currentTarget && event.propertyName === "opacity") setRetained(false);
        }}>{caption}</span>,
      anchor.current?.closest("dialog") ?? document.body,
    )}
  </span>;
}
