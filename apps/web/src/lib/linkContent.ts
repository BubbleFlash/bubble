type LinkPart = { value: string; href?: string };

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


export function firstLink(text: string) {
  return splitLinks(text).find(part => part.href)?.href ?? "";
}
