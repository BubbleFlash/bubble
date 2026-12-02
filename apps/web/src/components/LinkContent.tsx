import { Fragment, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { SEARCH_QUERY_MAX_LENGTH } from "@commune/shared";
import { api } from "../lib/api";
import { useAuth } from "../store/auth";
import { useNearViewport } from "../hooks/useNearViewport";

type LinkPart = { value: string; href?: string; hashtag?: boolean };

export function splitLinks(text: string): LinkPart[] {
  const parts: LinkPart[] = [];
  const pattern = /(?:https?:\/\/|www\.)[^\s<>"']+/gi;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    let raw = match[0];
    while (/[.,!?;:]$/.test(raw) || (raw.endsWith(")") && (raw.match(/\)/g)?.length ?? 0) > (raw.match(/\(/g)?.length ?? 0)) || (raw.endsWith("]") && (raw.match(/\]/g)?.length ?? 0) > (raw.match(/\[/g)?.length ?? 0))) raw = raw.slice(0, -1);
    if (!raw) continue;
    try {
      const url = new URL(/^www\./i.test(raw) ? `https://${raw}` : raw);
      if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password) continue;
      if (start > last) parts.push({ value: text.slice(last, start) });
      parts.push({ value: raw, href: url.href });
      last = start + raw.length;
    } catch { /* Leave invalid URLs as plain text. */ }
  }
  if (last < text.length) parts.push({ value: text.slice(last) });
  return parts;
}

export function youtubeId(href: string): string | null {
  try {
    const url = new URL(href);
    const host = url.hostname.toLowerCase();
    let id: string | null = null;
    if (host === "youtu.be") id = url.pathname.split("/")[1] ?? null;
    else if (["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"].includes(host)) {
      const segments = url.pathname.split("/").filter(Boolean);
      id = url.pathname === "/watch" ? url.searchParams.get("v") : ["shorts", "embed", "live"].includes(segments[0] ?? "") ? segments[1] ?? null : null;
    }
    return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
  } catch { return null; }
}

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
  const parts = useMemo(() => hashtags ? splitTextLinks(text) : splitLinks(text), [hashtags, text]);
  return <>{parts.map((part, index) => {
    if (part.href) return <a key={index} href={part.href} target="_blank" rel="noopener noreferrer ugc nofollow">{part.value}</a>;
    if (part.hashtag) return <Link key={index} to={`/search?q=${encodeURIComponent(part.value)}&type=posts`}>{part.value}</Link>;
    return <Fragment key={index}>{renderText ? renderText(part.value) : part.value}</Fragment>;
  })}</>;
}

interface Preview { title: string; description: string; site: string; image: string | null }

export function LinkPreview({ text }: { text: string }) {
  const { ref, near } = useNearViewport<HTMLAnchorElement>();
  const { user } = useAuth();
  const first = useMemo(() => splitLinks(text).find((part) => part.href)?.href ?? "", [text]);
  const [delayed, setDelayed] = useState(first);
  useEffect(() => { const timer = window.setTimeout(() => setDelayed(first), 700); return () => window.clearTimeout(timer); }, [first]);
  const id = youtubeId(first);
  const query = useQuery({
    queryKey: ["link-preview", user?.id, delayed],
    queryFn: () => api<{ preview: Preview | null }>("/link-preview", { method: "POST", body: { url: delayed } }),
    enabled: Boolean(near && user && first && !id && delayed === first),
    staleTime: 5 * 60_000,
    retry: false,
  });
  if (!first) return null;
  if (id) return <div className="link-preview link-preview--video"><iframe title="Видео YouTube" src={`https://www.youtube-nocookie.com/embed/${id}`} loading="lazy" referrerPolicy="strict-origin-when-cross-origin" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; web-share" allowFullScreen /></div>;
  const preview = (delayed === first ? query.data?.preview : null) ?? { title: "", description: "", site: new URL(first).hostname, image: null };
  return <a ref={ref} className="link-preview link-preview--site" href={first} target="_blank" rel="noopener noreferrer ugc nofollow">
    {preview.image && <img src={preview.image} alt="" loading="lazy" />}
    <span className="link-preview__text"><small>{preview.site}</small><strong>{preview.title || preview.site}</strong>{preview.description && <span>{preview.description}</span>}</span>
  </a>;
}
