import { useLayoutEffect, useRef, useState } from "react";
import { LinkedText, LinkPreview } from "./LinkContent";
import type { FeedCardState } from "../lib/feedWindow";

export default function PostText({ text, expandable = true, retained }: { text: string; expandable?: boolean; retained?: FeedCardState }) {
  const [expanded, setExpanded] = useState(retained?.expanded ?? false);
  const [visibleLink, setVisibleLink] = useState<string>();
  const body = useRef<HTMLParagraphElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const collapsed = expandable && !expanded;

  useLayoutEffect(() => {
    const element = body.current!;
    const button = toggle.current;
    const links = [...element.querySelectorAll("a")];
    const first = links[0];
    if (!collapsed) {
      if (button) button.hidden = false;
      setVisibleLink(first ? text : undefined);
      return;
    }

    // Reading after layout avoids measuring synchronously in the mount commit.
    const updateToggle = () => {
      button!.hidden = element.scrollHeight <= element.clientHeight + 1;
    };
    const size = new ResizeObserver(updateToggle);
    size.observe(element);
    const checkAfterFontLoad = () => {
      size.unobserve(element);
      size.observe(element);
    };
    document.fonts.addEventListener("loadingdone", checkAfterFontLoad);
    const stopMeasuring = () => {
      size.disconnect();
      document.fonts.removeEventListener("loadingdone", checkAfterFontLoad);
    };
    if (!first) return stopMeasuring;

    // CSS clipping does not remove offscreen links from the keyboard tab order.
    const visibility = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const visible = entry.intersectionRect.height > 0 && entry.intersectionRect.width > 0;
        (entry.target as HTMLAnchorElement).tabIndex = visible ? 0 : -1;
        if (entry.target === first) setVisibleLink(visible ? text : undefined);
      }
    }, { root: element });
    for (const link of links) {
      link.tabIndex = -1;
      visibility.observe(link);
    }
    return () => {
      stopMeasuring();
      visibility.disconnect();
      for (const link of links) link.removeAttribute("tabindex");
    };
  }, [text, collapsed]);

  return <>
    <div className="post-text__body">
      <p ref={body} className={collapsed ? "post-body post-body--clamped" : "post-body"}><LinkedText text={text} /></p>
      {expandable && <button ref={toggle} hidden type="button" className="link-btn post-read-more" aria-expanded={expanded}
        onClick={() => { if (retained) retained.expanded = !expanded; setExpanded(!expanded); }}>
        {expanded ? "Свернуть" : "Читать далее…"}
      </button>}
    </div>
    {visibleLink === text && <LinkPreview text={text} />}
  </>;
}
