import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "./Icon";
import { api } from "../lib/api";

export default function MessageContextMenu({
  x,
  y,
  busy,
  canModify = true,
  imageUrl,
  imageName = "image",
  onReply,
  onForward,
  onEdit,
  onDelete,
  onClose,
}: {
  x: number;
  y: number;
  busy: boolean;
  canModify?: boolean;
  imageUrl?: string;
  imageName?: string;
  onReply?: () => void;
  onForward?: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>();

  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const { width, height } = element.getBoundingClientRect();
    setPosition({
      left: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - height - 8)),
    });
  }, [x, y]);

  useLayoutEffect(() => {
    if (position) menu.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, [position]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const dismiss = () => onClose();
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    document.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
      document.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [onClose]);

  const handleSaveImage = async () => {
    if (!imageUrl) return;
    let targetUrl = imageUrl;
    try {
      if (imageUrl.startsWith("/messages/images/")) {
        const resolved = await api<{ url: string }>(imageUrl);
        targetUrl = resolved.url;
      }
      const response = await fetch(targetUrl);
      if (!response.ok) throw new Error("fetch failed");
      const blob = await response.blob();
      const ext = blob.type.split("/")[1]?.split(";")[0] || "png";
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      const baseName = imageName || "image";
      link.download = baseName.includes(".") ? baseName : `${baseName}.${ext}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);
    } catch {
      window.open(targetUrl, "_blank", "noopener,noreferrer");
    } finally {
      onClose();
    }
  };

  const root = document.querySelector(".aero-home");
  if (!root) return null;

  return createPortal(
    <div
      ref={menu}
      className="message-context-menu"
      role="menu"
      aria-label="Действия с сообщением"
      style={{
        left: position?.left ?? x,
        top: position?.top ?? y,
        visibility: position ? "visible" : "hidden",
      }}
    >
      {onReply && (
        <button type="button" role="menuitem" disabled={busy} onClick={onReply}>
          <Icon name="reply" size={15} /> Ответить
        </button>
      )}
      {onForward && (
        <button type="button" role="menuitem" disabled={busy} onClick={onForward}>
          <Icon name="forward" size={15} /> Переслать
        </button>
      )}
      {imageUrl && (
        <button type="button" role="menuitem" disabled={busy} onClick={handleSaveImage}>
          <Icon name="image" size={15} /> Сохранить изображение
        </button>
      )}
      {canModify && (
        <>
          <button type="button" role="menuitem" disabled={busy} onClick={onEdit}>
            <Icon name="pencil" size={15} /> Редактировать
          </button>
          <button type="button" role="menuitem" disabled={busy} onClick={onDelete}>
            <Icon name="trash" size={15} /> Удалить
          </button>
        </>
      )}
    </div>,
    root,
  );
}