import type { NotificationDTO, NotificationType } from "@commune/shared";
import type { InvalidateQueryFilters, QueryClient } from "@tanstack/react-query";
import type { MouseEvent } from "react";

export const notificationLabels: Record<NotificationType, string> = {
  follow: "Заявки в друзья",
  like: "Отметки «Нравится»",
  comment: "Комментарии",
  repost: "Репосты",
};

const postNotificationText: Record<NotificationType, string> = {
  follow: "хочет добавить вас в друзья",
  like: "понравилась ваша запись",
  comment: "прокомментировал вашу запись",
  repost: "поделился вашей записью",
};

export function notificationText(notification: NotificationDTO) {
  if (notification.type === "follow" && notification.friendRequestAccepted) return "принял(а) вашу заявку в друзья";
  if (notification.commentId && notification.type === "like") return "понравился ваш комментарий";
  if (notification.type === "repost" && (notification.repostedComment || notification.commentId)) return "поделился вашим комментарием";
  if (notification.commentId && notification.type === "comment" && !notification.postComment) return "ответил на ваш комментарий";
  return postNotificationText[notification.type];
}

export function notificationTarget(notification: NotificationDTO) {
  if (!notification.postId) return `/u/${notification.actor.username}`;
  const comment = notification.commentId;
  return `/posts/${notification.postId}${comment ? `?comment=${comment}#comment-${comment}` : ""}`;
}

export const hideNotificationToasts = "(max-width: 767px), (hover: none) and (pointer: coarse)";
export const notificationVersion = (notification: NotificationDTO) =>
  `${notification.id}/${notification.createdAt}`;

export const notificationLinkState = { fromNotification: true };

export function isNotificationNavigation(event: MouseEvent<HTMLAnchorElement>) {
  return !event.defaultPrevented && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
}

export async function invalidateNotificationQueries(client: QueryClient, filters: InvalidateQueryFilters) {
  // Invalidation alone can reuse the first pending GET, even when it predates the change.
  await client.cancelQueries(filters);
  await client.invalidateQueries(filters);
}
