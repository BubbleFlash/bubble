import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { NotificationDTO } from "@commune/shared";
import { Link, matchPath, useLocation } from "react-router-dom";
import { useNotificationReadSession } from "../hooks/useSocial";
import { isNotificationNavigation } from "../lib/notifications";
import NavigationIcon from "./NavigationIcon";
import NotificationList from "./NotificationList";

function linksToNotifications(target: EventTarget | null) {
  const link = target instanceof Element ? target.closest<HTMLAnchorElement>("a[href]") : null;
  return link?.origin === window.location.origin && Boolean(matchPath("/notifications", link.pathname));
}

export default function NotificationMenu({ count }: {
  count: number;
}) {
  const location = useLocation();
  const [openedAt, setOpenedAt] = useState<typeof location | null>(null);
  const open = openedAt === location;
  const onNotificationsPage = Boolean(matchPath("/notifications", location.pathname));
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { remember, finish } = useNotificationReadSession();
  const close = useCallback((selection?: NotificationDTO[]) => {
    finish(selection ?? (onNotificationsPage ? [] : undefined));
    setOpenedAt(null);
  }, [finish, onNotificationsPage]);

  useEffect(() => {
    if (openedAt && !open) close();
  }, [openedAt, open, close]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) {
        close(linksToNotifications(event.target) ? [] : undefined);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      close();
      if (root.current?.contains(document.activeElement)) button.current?.focus();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open, close]);

  return (
    <div className="notification-menu" ref={root} onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
        close(linksToNotifications(event.relatedTarget) ? [] : undefined);
      }
    }}>
      <button
        type="button"
        ref={button}
        className="icon-btn"
        aria-label="Уведомления"
        aria-description={count > 0 ? `Непрочитанных: ${count}` : undefined}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => open ? close() : setOpenedAt(location)}
      >
        <NavigationIcon name="bell" size={26} />
        {count > 0 && <span aria-hidden="true" className="badge">{count > 99 ? "99+" : count}</span>}
      </button>
      {open && (
        <section className="notification-popup" id={id} aria-label="Последние уведомления">
          <NotificationList compact onItems={remember} onSelect={(item, event) => {
            if (isNotificationNavigation(event)) {
              close(item.read ? [] : [item]);
            } else {
              close([]);
            }
          }} />
          <Link className="notification-popup-link" to="/notifications" onClick={() => close([])}>
            Открыть страницу уведомлений
          </Link>
        </section>
      )}
    </div>
  );
}
