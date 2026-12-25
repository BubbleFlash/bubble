import BadgeIcon from "./BadgeIcon";
import { Link } from "react-router-dom";
import { displayNameOf, type NotificationDTO, type SiteAppearance } from "@commune/shared";
import { useReadNotifications } from "../hooks/useSocial";
import { isNotificationNavigation, notificationLinkState, notificationTarget, notificationText, notificationVersion } from "../lib/notifications";
import { appearanceStyle } from "../lib/appearance";

export default function NotificationToasts({ items, dismiss, appearance }: {
  items: NotificationDTO[];
  dismiss: (version: string) => void;
  appearance?: Partial<SiteAppearance>;
}) {
  const { mutate: markRead } = useReadNotifications();

  return (
    <div className="notification-toasts" data-theme="aero-blue" data-custom-primary={Boolean(appearance?.primaryColor) || undefined}
      style={appearanceStyle(appearance)} aria-live="polite" aria-relevant="additions">
      {items.map((item) => {
        const version = notificationVersion(item);
        return (
          <Link key={version} className="notification-toast" to={notificationTarget(item)} state={notificationLinkState} onClick={(event) => {
            if (isNotificationNavigation(event) && !item.read) markRead([{ id: item.id, createdAt: item.createdAt }]);
            dismiss(version);
          }}>
            <strong>{displayNameOf(item.actor)}<BadgeIcon badge={item.actor.nicknameBadge} /></strong> {notificationText(item)}
          </Link>
        );
      })}
    </div>
  );
}
