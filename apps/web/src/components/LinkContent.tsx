import { Fragment, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { SEARCH_QUERY_MAX_LENGTH } from "@commune/shared";
import { api } from "../lib/api";
import { useAuth } from "../store/auth";
import { useNearViewport } from "../hooks/useNearViewport";
import { firstLink, splitLinks, youtubeId } from "../lib/linkContent";

export { splitLinks } from "../lib/linkContent";

type LinkPart = ReturnType<typeof splitLinks>[number] & { hashtag?: boolean };

export function splitTextLinks(text: string): LinkPart[] {
  const parts: LinkPart[] = [];
  for (const part of splitLinks(text)) {
    if (part.href) {
      parts.push(part);
      continue;
    }

    let last = 0;
    for (const match of part.value.matchAll(/(^|[^\p{L}\p{M}\p{N}_#])(#[\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*)/gu)) {
      const prefix = match[1]!;
      const tag = match[2]!;
      if (tag.length > SEARCH_QUERY_MAX_LENGTH) continue;
      const start = match.index + prefix.length;
      if (start > last) parts.push({ value: part.value.slice(last, start) });
      parts.push({ value: tag, hashtag: true });
      last = start + tag.length;
    }
    if (last < part.value.length) parts.push({ value: part.value.slice(last) });
  }
  return parts;
}

export function LinkedText({ text, hashtags = false, renderText }: {
  text: string;
  hashtags?: boolean;
  renderText?: (text: string) => ReactNode;
}) {
  const parts = useMemo<LinkPart[]>(() => hashtags ? splitTextLinks(text) : splitLinks(text), [hashtags, text]);
  return <>{parts.map((part, index) => {
    if (part.href) return <a key={index} href={part.href} target="_blank" rel="noopener noreferrer ugc nofollow">{part.value}</a>;
    if (part.hashtag) return <Link key={index} to={`/search?q=${encodeURIComponent(part.value)}&type=posts`}>{part.value}</Link>;
    return <Fragment key={index}>{renderText ? renderText(part.value) : part.value}</Fragment>;
  })}</>;
}

interface Preview { title: string; description: string; site: string; image: string | null }

function VideoPreview({ href, id }: { href: string; id: string }) {
  const { ref, near } = useNearViewport<HTMLDivElement>();
  return <div ref={ref} className="link-preview link-preview--video">
    <a className="link-preview__video-link" href={href} target="_blank" rel="noopener noreferrer ugc nofollow">Открыть на YouTube</a>
    {near && <iframe title="Видео YouTube" src={`https://www.youtube-nocookie.com/embed/${id}`} loading="lazy"
      referrerPolicy="strict-origin-when-cross-origin" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; web-share"
      allowFullScreen />}
  </div>;
}

function SitePreview({ href }: { href: string }) {
  const { ref, near } = useNearViewport<HTMLAnchorElement>();
  const { user } = useAuth();
  const [delayed, setDelayed] = useState(href);
  useEffect(() => { const timer = window.setTimeout(() => setDelayed(href), 700); return () => window.clearTimeout(timer); }, [href]);
  const query = useQuery({
    queryKey: ["link-preview", user?.id, delayed],
    queryFn: () => api<{ preview: Preview | null }>("/link-preview", { method: "POST", body: { url: delayed } }),
    enabled: Boolean(near && user && delayed === href),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const preview = (delayed === href ? query.data?.preview : null) ?? { title: "", description: "", site: new URL(href).hostname, image: null };
  return <a ref={ref} className="link-preview link-preview--site" href={href} target="_blank" rel="noopener noreferrer ugc nofollow">
    {preview.image && <img src={preview.image} alt="" loading="lazy" />}
    <span className="link-preview__text"><small>{preview.site}</small><strong>{preview.title || preview.site}</strong>{preview.description && <span>{preview.description}</span>}</span>
  </a>;
}

export function LinkPreview({ text }: { text: string }) {
  const href = useMemo(() => firstLink(text), [text]);
  if (!href) return null;
  const id = youtubeId(href);
  return id ? <VideoPreview key={id} href={href} id={id} /> : <SitePreview href={href} />;
}
