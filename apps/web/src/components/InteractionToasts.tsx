import { useEffect, useState } from "react";
import type { InteractionDenial, SiteAppearance } from "@commune/shared";
import { interactionText } from "../lib/api";
import { appearanceStyle } from "../lib/appearance";
export default function InteractionToasts({ appearance }: { appearance?: Partial<SiteAppearance> }) {
  const [denials, setDenials] = useState<InteractionDenial[]>([]);
  useEffect(() => {
    const onDenied = (event: Event) => {
      const denial = (event as CustomEvent<InteractionDenial>).detail;
      setDenials(list => list.some(item => interactionText(item) === interactionText(denial)) ? list : [...list, denial]);
    };
    window.addEventListener("interaction-denied", onDenied);
    return () => window.removeEventListener("interaction-denied", onDenied);
  }, []);
  return <div className="notification-toasts interaction-toasts" data-theme="aero-blue" data-custom-primary={Boolean(appearance?.primaryColor) || undefined} style={appearanceStyle(appearance)} aria-live="assertive">
    {denials.map(denial => <div className="notification-toast interaction-toast" key={interactionText(denial)} role="alert">
      <strong>Действие недоступно</strong><p>{interactionText(denial)}</p>
      <button className="btn" type="button" onClick={() => setDenials(list => list.filter(item => item !== denial))}>Понятно</button>
    </div>)}
  </div>;
}
