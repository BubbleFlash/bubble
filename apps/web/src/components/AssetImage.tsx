import { useCallback, useEffect, useState, useSyncExternalStore, type ImgHTMLAttributes, type RefCallback } from "react";
import { isAnimatedUpload, animatedPreviewWidths, imagePreviews, type ImagePreviewKind } from "@commune/shared";
import { useNearViewport } from "../hooks/useNearViewport";
import { assetUrl } from "../lib/api";

type ImageProps = ImgHTMLAttributes<HTMLImageElement> & { imageRef?: RefCallback<HTMLImageElement> };

function subscribeVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

const visibleTab = () => !document.hidden;

// Keep the layout box and frame effects. Dropping both sources releases the animated decoder.
function AnimatedPreview({ imageRef, src, srcSet, onLoad, style, ...props }: ImageProps) {
  const { ref, near } = useNearViewport<HTMLImageElement>("80px 0px", false);
  const attach = useCallback((element: HTMLImageElement | null) => {
    ref(element);
    imageRef?.(element);
  }, [ref, imageRef]);
  const visible = useSyncExternalStore(subscribeVisibility, visibleTab);
  const [state, setState] = useState<"initial" | "ready" | "paused">("initial");
  // Let native lazy loading prefetch avatars before scrolling reaches them.
  // Hide offscreen frames immediately, but avoid tearing down and reloading
  // a decoder during a short scroll. Hidden gallery slides must finish loading.
  useEffect(() => {
    if (near || state !== "ready") return;
    const timer = window.setTimeout(() => setState("paused"), 2200);
    return () => window.clearTimeout(timer);
  }, [near, state]);
  const active = visible && (near || state !== "paused");
  return <img {...props} ref={attach} style={near || state === "initial" ? style : { ...style, visibility: "hidden" }}
    srcSet={active ? srcSet : undefined} src={active ? src : undefined}
    onLoad={event => {
      if (!active) return;
      setState("ready");
      onLoad?.(event);
    }} />;
}

/** Opt in to short-lived storage redirects, with a same-origin fallback on failure. */
export default function AssetImage({
  src,
  onError,
  imageRef,
  preview,
  ...props
}: ImageProps & { preview?: ImagePreviewKind }) {
  const [failedSource, setFailedSource] = useState<string>();
  const localUpload = Boolean(src?.startsWith("/uploads/"));
  const proxy = localUpload ? assetUrl(src) : src;
  const direct = localUpload && failedSource !== src;
  const original = direct ? `${proxy}?direct=1` : proxy;
  if (localUpload && preview && src && isAnimatedUpload(src)) {
    const widths = animatedPreviewWidths[preview];
    // Set just one source at a time. Removing srcset with a fallback src still
    // present can trigger a fresh GET for every image as the page is hidden.
    return <AnimatedPreview key={src} {...props} imageRef={imageRef}
      srcSet={direct ? widths.map(width => `${proxy}?w=${width} ${width}w`).join(", ") : undefined}
      src={direct ? undefined : proxy}
      onError={event => {
        if (direct) setFailedSource(src);
        else onError?.(event);
      }} />;
  }
  const variants = direct && src && preview ? imagePreviews(src) : undefined;
  const srcSet = variants?.widths.length && variants.kind === preview
    ? [...variants.widths.map(width => `${proxy}?w=${width} ${width}w`), `${original} ${variants.originalWidth}w`].join(", ")
    : props.srcSet;
  return (
    <img
      {...props}
      ref={imageRef}
      src={original}
      srcSet={srcSet}
      onError={(event) => {
        if (direct) setFailedSource(src);
        else onError?.(event);
      }}
    />
  );
}
