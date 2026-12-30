import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getPageScroller } from "../lib/scrollToTop";

export default function BackToTop({ route }: { route: string }) {
  const scroller = useRef<Element | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const showing = useRef(false);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const main = document.getElementById("main");
    const update = (event?: Event) => {
      const page = getPageScroller();
      if (event?.target === main) scroller.current = main;
      else if (!event || event.target === page || event.target === document || event.target === window) scroller.current = page;
      else return;
      const next = (scroller.current?.scrollTop ?? 0) > 480;
      if (next !== showing.current) {
        showing.current = next;
        setVisible(next);
      }
    };
    update();
    window.addEventListener("scroll", update, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", update, true);
  }, [route]);
  useLayoutEffect(() => {
    const control = button.current;
    const main = document.getElementById("main");
    if (!control || !main) return;
    const chrome = document.querySelector(".aero-window-chrome");
    const dock = document.querySelector(".aero-bottom-dock");
    const gap = 8;
    let composers: Element[] = [];
    let lift = 0;
    let frame = 0;
    const position = () => {
      frame = 0;
      const bounds = control.getBoundingClientRect();
      const baseTop = bounds.top + lift;
      const forms = composers
        .map((form) => form.getBoundingClientRect())
        .filter((rect) => rect.height && rect.right > bounds.left && rect.left < bounds.right)
        .sort((a, b) => b.top - a.top);
      let top = baseTop;
      for (const rect of forms) {
        if (rect.bottom + gap > top && rect.top < top + bounds.height + gap) {
          top = rect.top - bounds.height - gap;
        }
      }
      const obscured = top < (chrome?.getBoundingClientRect().bottom ?? 0) + gap;
      if (lift !== baseTop - top) {
        lift = baseTop - top;
        control.style.setProperty("--back-to-top-lift", `${lift}px`);
      }
      control.toggleAttribute("data-obscured", obscured);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(position); };
    const observer = new ResizeObserver(schedule);
    const observeComposers = () => {
      composers.forEach((composer) => observer.unobserve(composer));
      composers = [...main.querySelectorAll(".inline-comments > form, form.composer")];
      composers.forEach((composer) => observer.observe(composer));
    };
    const mutations = new MutationObserver((records) => {
      const formsChanged = records.some(({ addedNodes, removedNodes }) => [...addedNodes, ...removedNodes]
        .some((node) => node instanceof Element && (node.matches("form") || node.querySelector("form"))));
      if (formsChanged) {
        observeComposers();
        schedule();
      }
    });
    observer.observe(main);
    if (dock) observer.observe(dock);
    if (chrome) observer.observe(chrome);
    observeComposers();
    mutations.observe(main, { childList: true, subtree: true });
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    position();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      mutations.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      control.style.removeProperty("--back-to-top-lift");
      control.removeAttribute("data-obscured");
    };
  }, [route, visible]);
  if (!visible) return null;
  return <button ref={button} type="button" className="btn back-to-top" aria-label="Вернуться к началу" title="Вернуться к началу" onClick={() => {
    document.getElementById("main")?.focus({ preventScroll: true });
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scroller.current?.scrollTo({ top: 0, behavior: reducedMotion ? "instant" : "smooth" });
  }}>↑</button>;
}
