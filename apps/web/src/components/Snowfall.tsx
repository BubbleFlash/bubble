import { useEffect, useRef } from "react";
import type { CSSProperties } from "react";
import { useSnowfallEnabled } from "../lib/snowfallPreference";
import "../styles/snowfall.css";

// Every other desktop position is populated first so mobile keeps even coverage.
const positions = [4, 17, 26, 39, 49, 61, 72, 83, 95, 10, 22, 33, 44, 55, 66, 77, 89, 98];
const flakes = positions.map((left, index) => {
  const duration = 12 + (index * 7) % 13;
  return {
    left: `${left}%`,
    width: `${9 + (index * 5) % 10}px`,
    opacity: 0.46 + ((index * 3) % 5) * 0.1,
    animationDuration: `${duration}s`,
    animationDelay: `${-duration * (((index * 7) % positions.length) + 1) / (positions.length + 1)}s`,
    "--snow-drift": `${index % 2 === 0 ? 22 : -28}px`,
  } as CSSProperties;
});

export default function Snowfall() {
  const enabled = useSnowfallEnabled();
  const layer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = layer.current;
    if (!element) return;
    const update = () => element.toggleAttribute("data-paused", document.hidden);
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [enabled]);

  if (!enabled) return null;
  return (
    <div className="site-snowfall" ref={layer} aria-hidden="true">
      {flakes.map((style) => <span className="site-snowflake" key={style.left} style={style} />)}
    </div>
  );
}
