import { createContext, useContext, type CSSProperties } from "react";
import { displayNameOf, avatarFrameSchema, type AvatarFrame } from "@commune/shared";
import { useAuth } from "../store/auth";
import { API_BASE } from "../lib/api";
import AssetImage from "./AssetImage";
import { hueFor } from "../lib/hue";
import { Link } from "react-router-dom";
import { useProfilePresence } from "../hooks/useProfilePresence";
import { useNearViewport } from "../hooks/useNearViewport";
import OnlineStatus from "./OnlineStatus";

export const ProfileAvatarPresence = createContext(true);

function LiveStatus({ username }: { username: string }) {
  const online = useProfilePresence(username);
  return online === undefined ? null : <OnlineStatus online={online} />;
}

/** Opt-in link: keep the base Avatar decorative inside existing links. */
export function ProfileAvatar({ trackOnline = true, online, ...props }: Parameters<typeof Avatar>[0]) {
  const showPresence = useContext(ProfileAvatarPresence);
  return (
    <Link className="profile-avatar-link" to={`/u/${props.username}`} aria-label={`Открыть профиль ${displayNameOf(props)}`}>
      <Avatar {...props} trackOnline={showPresence && trackOnline} online={showPresence ? online : undefined} />
    </Link>
  );
}

/** Profile photo, or a colored square with the user's initial when there is none. */
export default function Avatar({
  username,
  displayName,
  url,
  size = 40,
  sizes = `${size}px`,
  loading = "lazy",
  frame,
  preview = false,
  framePreview,
  trackOnline = false,
  online,
}: {
  username: string;
  displayName?: string;
  url?: string | null;
  size?: number;
  sizes?: string;
  loading?: "eager" | "lazy";
  frame?: AvatarFrame | null;
  preview?: boolean;
  framePreview?: string;
  trackOnline?: boolean;
  online?: boolean;
}) {
  const { user, confirmed } = useAuth();
  const isMe = user?.username === username;
  const status = isMe ? true : online;
  const selectedFrame = isMe && !preview ? user.avatarFrame : frame;
  const effect = selectedFrame && avatarFrameSchema.safeParse(selectedFrame).data;
  const style = {
    width: size,
    height: size,
    fontSize: Math.round(size * 0.42),
    ...(effect && {
      "--avatar-glow": effect.color,
      "--avatar-glow-radius": `calc(${effect.intensity * 1.2 + 1}px * var(--avatar-glow-scale, 1))`,
    }),
  } as CSSProperties;
  const effectName = effect?.effect === "none" ? undefined : effect?.effect;
  const { ref, near } = useNearViewport<HTMLElement>("96px 0px", false);
  const imageId = effect?.imageId;
  const local = preview && framePreview?.startsWith("blob:") ? framePreview : undefined;
  const image = local ?? (imageId && `${API_BASE}/avatar-frames/${imageId}`);
  const avatarRef = effectName === "pulse" || image ? ref : undefined;
  const pulsing = effectName === "pulse" && near;
  const hue = hueFor(username);
  const avatar = url ? (
    <AssetImage className="avatar" imageRef={avatarRef} data-frame={effectName} src={url} alt="" style={style} loading={loading} decoding="async" width={size} height={size} preview="avatar" sizes={sizes} />
  ) : (
    <span
      ref={avatarRef}
      className="avatar avatar-fallback"
      data-frame={effectName}
      style={{ ...style, background: hue.bg, color: hue.fg }}
      aria-hidden="true"
    >
      {Array.from(displayNameOf({ username, displayName }))[0]?.toUpperCase()}
    </span>
  );
  if (!trackOnline && online === undefined && !avatarRef) return avatar;
  const placement = image && effect?.placement;
  const wrapperStyle: CSSProperties = avatarRef ? { ...style } : { width: size, height: size };
  let frameStyle: CSSProperties | undefined;
  if (placement) {
    const { scale, x, y } = placement;
    const edge = (scale - 100) / 2;
    frameStyle = { inset: `${y - edge}% ${-x - edge}% ${-y - edge}% ${x - edge}%` };
    // Reserve the union of the photo and frame before the observer mounts the image.
    if (!preview) {
      const space = (offset: number) => `calc(var(--avatar-size, ${size}px) * ${Math.max(0, edge + offset) / 100})`;
      wrapperStyle.margin = `calc(${space(-y)} + var(--avatar-shift, 0px)) ${space(x)} ${space(y)} ${space(-x)}`;
    }
  }
  return <span className={effectName === "pulse" ? "avatar-presence avatar-pulse" : "avatar-presence"} data-pulse-halo={pulsing || undefined} style={wrapperStyle}>
    {avatar}
    {image && near && (
      <picture key={image} className="avatar-frame-image" style={frameStyle} aria-hidden="true">
        {!local && imageId?.endsWith("-a") && <source media="(prefers-reduced-motion: reduce)" srcSet={image + "?still=1"} />}
        <img src={image} alt="" decoding="async" draggable={false} onError={event => { event.currentTarget.hidden = true; }} onLoad={event => { event.currentTarget.hidden = false; }} />
      </picture>
    )}
    {(trackOnline || online !== undefined) && status !== undefined && <OnlineStatus online={status} />}
    {trackOnline && status === undefined && user && confirmed && <LiveStatus username={username} />}
  </span>;
}
