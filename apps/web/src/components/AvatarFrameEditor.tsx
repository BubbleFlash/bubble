import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  MAX_FRAME_OFFSET, MAX_FRAME_SCALE, MIN_FRAME_SCALE, type AccountUser, type AvatarFrame,
} from "@commune/shared";
import Avatar from "./Avatar";

const compactScreen = "(max-width: 600px) and (max-height: 700px)";
const centered = { scale: MIN_FRAME_SCALE, x: 0, y: 0 };
const clamp = (n: number) => Math.min(MAX_FRAME_OFFSET, Math.max(-MAX_FRAME_OFFSET, Math.round(n)));

export default function AvatarFrameEditor({ user, frame, previewUrl, onChange, children }: {
  user: AccountUser;
  frame: AvatarFrame | null;
  previewUrl?: string;
  onChange: (frame: AvatarFrame) => void;
  children: ReactNode;
}) {
  const hasImage = Boolean(previewUrl || frame?.imageId);
  const [compact, setCompact] = useState(() => window.matchMedia(compactScreen).matches);
  useEffect(() => {
    const media = window.matchMedia(compactScreen);
    const update = () => setCompact(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const previewSize = compact ? 60 : 120;
  const position = frame?.placement ?? centered;
  const preview = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // On small screens the upload button can stay anchored while the new controls push the preview offscreen.
    if (previewUrl) preview.current?.scrollIntoView({ block: compact ? "start" : "nearest", behavior: "instant" });
  }, [previewUrl, compact]);
  const drag = useRef({ left: 0, top: 0, x: 0, y: 0 });
  const ranges = [
    ["scale", "Масштаб", "Масштаб", MIN_FRAME_SCALE, MAX_FRAME_SCALE],
    ["x", "По горизонтали", "Сдвиг X", -MAX_FRAME_OFFSET, MAX_FRAME_OFFSET],
    ["y", "По вертикали", "Сдвиг Y", -MAX_FRAME_OFFSET, MAX_FRAME_OFFSET],
  ] as const;

  return (
    <div className="appearance-avatar-options" data-compact={(compact && hasImage) || undefined}>
      <div
        ref={preview}
        className="appearance-avatar-preview"
        data-adjustable={hasImage || undefined}
        onDragStart={event => event.preventDefault()}
        onPointerDown={event => {
          if (!hasImage || !event.isPrimary || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { left: event.clientX, top: event.clientY, x: position.x, y: position.y };
        }}
        onPointerMove={event => {
          if (!frame || !hasImage || !event.isPrimary || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const start = drag.current;
          const x = clamp(start.x + (event.clientX - start.left) * 100 / previewSize);
          const y = clamp(start.y + (event.clientY - start.top) * 100 / previewSize);
          if (x !== position.x || y !== position.y) onChange({ ...frame, placement: { ...position, x, y } });
        }}
      >
        <Avatar username={user.username} displayName={user.displayName} url={user.avatarUrl}
          size={hasImage ? previewSize : 68} frame={frame} framePreview={previewUrl} preview />
      </div>
      <div className="appearance-frame-controls">
        {frame && hasImage && (
          <>
            <div className="appearance-frame-actions">
              <button type="button" className="btn" onClick={() => onChange({ ...frame, placement: centered })}>
                По краям
              </button>
            </div>
            <div className="appearance-frame-sliders">
              {ranges.map(([key, label, shortLabel, min, max]) => (
                <label key={key}>
                  <span>{compact ? shortLabel : label} · {position[key]}%</span>
                  <input type="range" min={min} max={max} value={position[key]} aria-label={label}
                    aria-valuetext={position[key] + "%"}
                    onChange={event => onChange({ ...frame, placement: { ...position, [key]: event.target.valueAsNumber } })} />
                </label>
              ))}
            </div>
            <p className="muted">Рамку можно перетащить на аватаре.</p>
          </>
        )}
        {children}
      </div>
    </div>
  );
}
