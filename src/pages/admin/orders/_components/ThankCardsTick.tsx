import { useState } from "react";
import { cardsWithLabels, saveCardsWithLabels } from "./thank-cards.ts";

/** "Also open thank-you cards", beside the label buttons. Remembered. */
export function ThankCardsTick({ className = "" }: { className?: string }) {
  const [on, setOn] = useState(cardsWithLabels);
  return (
    <label className={`flex min-h-10 cursor-pointer items-center gap-2 text-sm font-medium ${className}`}>
      <input type="checkbox" className="size-5 accent-emerald-700" checked={on} onChange={(e) => { setOn(e.target.checked); saveCardsWithLabels(e.target.checked); }} />
      Also open the thank-you cards in a new window
    </label>
  );
}
