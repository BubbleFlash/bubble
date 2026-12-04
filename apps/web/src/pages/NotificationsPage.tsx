import type { NotificationDTO } from "@commune/shared";
import NotificationList from "../components/NotificationList";
import { useReadNotifications } from "../hooks/useSocial";
import { isNotificationNavigation } from "../lib/notifications";

export default function NotificationsPage({ onItems }: { onItems: (items: NotificationDTO[]) => void }) {
  const { mutate: markRead } = useReadNotifications();

  return (
    <>
      <h1 className="page-title">Уведомления</h1>
      <NotificationList onItems={onItems} onSelect={({ id, createdAt, read }, event) => {
        if (!read && isNotificationNavigation(event)) markRead([{ id, createdAt }]);
      }} />
    </>
  );
}
