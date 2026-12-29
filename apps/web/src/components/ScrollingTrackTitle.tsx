import { useLayoutEffect, useRef } from "react";

/** The parent clips the text and defines the distance travelled. */
export default function ScrollingTrackTitle({ name }: { name: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const text = ref.current!;
    const container = text.parentElement!;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let animation: Animation | undefined;
    const update = () => {
      animation?.cancel();
      const distance = text.scrollWidth - container.clientWidth;
      if (!container.clientWidth || distance <= 0 || motion.matches) return;
      const travel = distance / 30 * 1000;
      const duration = 3500 + travel * 2;
      const end = "translateX(-" + distance + "px)";
      animation = text.animate([
        { transform: "translateX(0)", offset: 0 },
        { transform: "translateX(0)", offset: 2000 / duration },
        { transform: end, offset: (2000 + travel) / duration },
        { transform: end, offset: (3500 + travel) / duration },
        { transform: "translateX(0)", offset: 1 },
      ], { duration, iterations: Infinity, easing: "linear" });
    };
    const observer = new ResizeObserver(update);
    observer.observe(container);
    observer.observe(text);
    motion.addEventListener("change", update);
    update();
    return () => {
      observer.disconnect();
      motion.removeEventListener("change", update);
      animation?.cancel();
    };
  }, [name]);
  return <span ref={ref}>{name}</span>;
}
