// The hero: Kaja's safe opening as the page scrolls. Scrolling down opens it
// in layers (the lid, the owner's safe, the tUSD, the managers' pockets with
// their cap lights); scrolling up closes it again.
//
// One requestAnimationFrame callback per scroll reads the position and sets
// a progress value (0 to 1). With the frame sequence (./config) a canvas
// draws the matching frame: the first frame shows at once as a poster, the
// rest load after the first paint. Without it, or if the frames fail to
// load, SVG layers move by transform and opacity, driven by the CSS variable
// --p. Nothing here forces layout. With reduced motion the opened safe stays
// still.
import { useEffect, useRef, useState } from "react";

import { HERO_FRAMES } from "./config";

const CAPTIONS = [
  { at: 0.25, text: "The owner's safe: only the owner moves it" },
  { at: 0.5, text: "tUSD, a stablecoin, is the shop's money" },
  { at: 0.75, text: "Each manager gets a pocket with a daily cap" },
];

function reducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function ExplodedSafe() {
  const track = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const frames = useRef<HTMLImageElement[]>([]);
  const progress = useRef(0);
  const [mode, setMode] = useState<"frames" | "svg">(HERO_FRAMES ? "frames" : "svg");
  const [ready, setReady] = useState(false);
  const [still] = useState(reducedMotion);

  // Draw the frame (or set --p) for the current scroll position.
  useEffect(() => {
    let raf = 0;
    const paint = () => {
      raf = 0;
      const el = track.current;
      if (!el || !stage.current) return;
      const rect = el.getBoundingClientRect();
      const span = rect.height - window.innerHeight;
      const p = still || span <= 0 ? 1 : Math.min(1, Math.max(0, -rect.top / span));
      progress.current = p;
      stage.current.style.setProperty("--p", p.toFixed(4));
      if (mode === "frames" && ready && HERO_FRAMES && canvas.current) {
        const img = frames.current[Math.round(p * (HERO_FRAMES.count - 1))];
        const ctx = canvas.current.getContext("2d");
        if (ctx && img?.complete && img.naturalWidth > 0) ctx.drawImage(img, 0, 0, HERO_FRAMES.width, HERO_FRAMES.height);
      }
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(paint);
    };
    paint();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [mode, ready, still]);

  // Load the frames once the visitor starts scrolling (never for reduced
  // motion): a visitor who does not scroll downloads one frame, not 73.
  useEffect(() => {
    if (mode !== "frames" || still || !HERO_FRAMES) return;
    const seq = HERO_FRAMES;
    const start = () => {
      let loaded = 0;
      frames.current = Array.from({ length: seq.count }, (_, i) => {
        const img = new Image();
        img.decoding = "async";
        img.onload = () => {
          loaded += 1;
          if (loaded === seq.count) setReady(true);
        };
        img.onerror = () => {
          if (i === 0) setMode("svg");
        };
        img.src = seq.url(i);
        return img;
      });
    };
    let started = false;
    const go = () => {
      if (started) return;
      started = true;
      events.forEach((e) => window.removeEventListener(e, go));
      start();
    };
    const events = ["scroll", "wheel", "touchstart", "keydown"] as const;
    events.forEach((e) => window.addEventListener(e, go, { passive: true, once: true }));
    if (window.scrollY > 0) go();
    return () => events.forEach((e) => window.removeEventListener(e, go));
  }, [mode, still]);

  const poster = HERO_FRAMES ? HERO_FRAMES.url(still ? HERO_FRAMES.count - 1 : 0) : "";

  return (
    <section ref={track} className="safe-track" aria-label="Kaja's safe, opened in layers as you scroll">
      <div ref={stage} className="safe-stage">
        {mode === "frames" && HERO_FRAMES ? (
          <div className="frames" style={{ aspectRatio: `${HERO_FRAMES.width} / ${HERO_FRAMES.height}` }}>
            <img
              className="poster"
              src={poster}
              width={HERO_FRAMES.width}
              height={HERO_FRAMES.height}
              alt="Kaja's safe: a lid, the owner's safe, tUSD coins and three managers' pockets with cap lights"
              fetchPriority="high"
              onError={() => setMode("svg")}
            />
            <canvas
              ref={canvas}
              className={`frame-canvas ${ready ? "on" : ""}`}
              width={HERO_FRAMES.width}
              height={HERO_FRAMES.height}
              aria-hidden="true"
            />
          </div>
        ) : (
          <SafeLayers />
        )}
        <ol className="captions" aria-hidden="true">
          {CAPTIONS.map((c, i) => (
            <li key={c.text} style={{ ["--at" as string]: c.at, ["--i" as string]: i }}>
              {c.text}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/** The SVG version: each layer's offset is a multiple of --p (see styles.css). */
function SafeLayers() {
  return (
    <div className="safe" role="img" aria-label="Kaja's safe opened in layers: the lid, the owner's safe, managers' pockets with daily caps, tUSD coins and the brake">
      <svg className="layer base" viewBox="0 0 400 400" aria-hidden="true">
        <rect x="70" y="190" width="260" height="150" rx="18" fill="#2B2F3D" />
        <rect x="88" y="208" width="224" height="114" rx="12" fill="#363B4D" />
        <circle cx="200" cy="265" r="30" fill="none" stroke="#D9B25C" strokeWidth="6" />
      </svg>
      <svg className="layer pocket left" viewBox="0 0 400 400" aria-hidden="true">
        <rect x="40" y="150" width="120" height="80" rx="14" fill="#2F3443" />
        <rect x="70" y="196" width="60" height="8" rx="4" fill="#4FD1A8" />
      </svg>
      <svg className="layer pocket right" viewBox="0 0 400 400" aria-hidden="true">
        <rect x="240" y="150" width="120" height="80" rx="14" fill="#2F3443" />
        <rect x="270" y="196" width="60" height="8" rx="4" fill="#F0924F" />
      </svg>
      <svg className="layer coins" viewBox="0 0 400 400" aria-hidden="true">
        <ellipse cx="200" cy="126" rx="26" ry="9" fill="#9C9FA8" />
        <ellipse cx="200" cy="118" rx="26" ry="9" fill="#C9CCD4" />
      </svg>
      <svg className="layer lid" viewBox="0 0 400 400" aria-hidden="true">
        <rect x="62" y="168" width="276" height="30" rx="12" fill="#3A3F52" />
      </svg>
    </div>
  );
}
