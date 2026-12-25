import { useEffect, useState } from "react";
import type { WallpaperDTO } from "@commune/shared";
import type { useWallpaperReaction, useWallpaperRemoval } from "../hooks/useWallpapers";
import Icon from "./Icon";
import HideContentButton from "./HideContentButton";

export default function WallpaperTileActions({
  item,
  reaction,
  removal,
  onReport,
}: {
  item: WallpaperDTO;
  reaction: ReturnType<typeof useWallpaperReaction>;
  removal: ReturnType<typeof useWallpaperRemoval>;
  onReport: (trigger: HTMLButtonElement) => void;
}) {
  const deadline = item.mine ? item.deleteUntil : undefined;
  const [expiredDeadline, setExpiredDeadline] = useState(() =>
    deadline && deadline <= Date.now() ? deadline : undefined,
  );

  useEffect(() => {
    if (!deadline) return;
    if (expiredDeadline === deadline) return;
    const timer = window.setTimeout(() => setExpiredDeadline(deadline), Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [deadline, expiredDeadline]);

  return (
    <div className="wallpaper-tile-actions">
      <button
        type="button"
        className="wallpaper-like"
        aria-label={`Нравится: ${item.likeCount}`}
        title="Нравится"
        aria-pressed={item.liked}
        disabled={reaction.isPending}
        onClick={() => reaction.mutate({ id: item.id, kind: "like", enabled: !item.liked })}
      >
        <Icon name="heart" size={14} filled={item.liked} />
        <span aria-hidden="true">{item.likeCount}</span>
      </button>
      <button
        type="button"
        className="wallpaper-favorite"
        aria-label="Избранное"
        title="Избранное"
        aria-pressed={item.favorite}
        disabled={reaction.isPending}
        onClick={() =>
          reaction.mutate({
            id: item.id,
            kind: "favorite",
            enabled: !item.favorite,
          })
        }
      >
        <Icon name="star" size={14} filled={item.favorite} />
      </button>
      {deadline && expiredDeadline !== deadline ? (
        <button
          type="button"
          aria-label="Удалить фон из каталога"
          title="Удалить фон из каталога (доступно в первые 5 минут)"
          disabled={removal.isPending}
          onClick={() => {
            if (window.confirm(`Удалить фон «${item.name}» из каталога?`)) removal.mutate(item.id);
          }}
        >
          <Icon name="trash" size={14} />
        </button>
      ) : (
        <button
          type="button"
          aria-label="Пожаловаться на фон"
          title={item.mine ? "Это ваш фон" : "Пожаловаться на фон"}
          disabled={item.mine}
          data-report-id={item.id}
          onClick={(event) => onReport(event.currentTarget)}
        >
          <Icon name="flag" size={14} />
        </button>
      )}
      <HideContentButton kind="wallpaper" id={item.id} mine={item.mine} canHideWallpaper={item.canHide} />
    </div>
  );
}
