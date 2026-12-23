import { useRef, useState } from "react";

/** The chess-stats icon (the knight tile). Easter egg: five quick clicks in a
 * row make it pop, spin twice and settle back; a pause of more than 1.4 s
 * resets the streak. Ignored while the animation runs (and under reduced
 * motion). */
const CLICKS = 5;

export function BrandLogo({ size }: { size: number }) {
  const streak = useRef({ n: 0, t: 0 });
  const [spinning, setSpinning] = useState(false);

  function onClick() {
    if (spinning) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const now = performance.now();
    const s = streak.current;
    s.n = now - s.t < 1400 ? s.n + 1 : 1;
    s.t = now;
    if (s.n >= CLICKS) {
      s.n = 0;
      setSpinning(true);
    }
  }

  return (
    <img
      src="/favicon.svg"
      alt=""
      width={size}
      height={size}
      draggable={false}
      onClick={onClick}
      onAnimationEnd={() => setSpinning(false)}
      className={`select-none ${spinning ? "logo-spin" : ""}`}
    />
  );
}
