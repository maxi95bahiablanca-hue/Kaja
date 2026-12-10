// Kaja's safe opening as it moves up the screen. The page always scrolls
// freely: nothing is pinned. The safe's position in the viewport sets the
// progress (closed while it enters from the bottom, open by the time it
// reaches the upper part of the screen; scrolling back closes it).
//
// One requestAnimationFrame callback per scroll reads that position. With
// the frame sequence (./config) a canvas draws the matching frame; the first
// frame is the image until the others load, which they do when the safe
// comes near the screen. Without frames, or if they fail, SVG layers move by
// transform and opacity through the CSS variable --p. Nothing here forces
// layout. With reduced motion the opened safe stays still.
import { useEffect, useRef, useState } from "react";

import { HERO_FRAMES } from "./config";

function reducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function ExplodedSafe({ captions, alt }: { captions: string[]; alt: string }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const frames = useRef<HTMLImageElement[]>([]);
  const [mode, setMode] = useState<"frames" | "svg">(HERO_FRAMES ? "frames" : "svg");
  const [ready, setReady] = useState(false);
  const [still] = useState(reducedMotion);

  useEffect(() => {
    let raf = 0;
    const paint = () => {
      raf = 0;
      const el = box.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight;
      // 0 when the safe's top is at 90 % of the screen, 1 when it is at 15 %.
      const p = still ? 1 : Math.min(1, Math.max(0, (vh * 0.9 - rect.top) / (vh * 0.75)));
      el.style.setProperty("--p", p.toFixed(4));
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

  // Load the frames when the safe comes within a screen of view.
  useEffect(() => {
    if (mode !== "frames" || still || !HERO_FRAMES || !box.current) return;
    const seq = HERO_FRAMES;
    const watch = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        watch.disconnect();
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
      },
      { rootMargin: "100% 0px" },
    );
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [mode, still]);

  return (
    <div ref={box} className="safe-box">
      {mode === "frames" && HERO_FRAMES ? (
        <div className="frames" style={{ aspectRatio: `${HERO_FRAMES.width} / ${HERO_FRAMES.height}` }}>
          <img
            src={HERO_FRAMES.url(still ? HERO_FRAMES.count - 1 : 0)}
            width={HERO_FRAMES.width}
            height={HERO_FRAMES.height}
            alt={alt}
            loading="lazy"
            decoding="async"
            onError={() => setMode("svg")}
          />
          <canvas ref={canvas} className={ready ? "on" : ""} width={HERO_FRAMES.width} height={HERO_FRAMES.height} aria-hidden="true" />
        </div>
      ) : (
        <SafeLayers alt={alt} />
      )}
      <ol className="captions" aria-hidden="true">
        {captions.map((text, i) => (
          <li key={text} style={{ ["--at" as string]: 0.2 + i * 0.25 }}>
            {text}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The SVG version: each layer's offset is a multiple of --p (see styles.css). */
function SafeLayers({ alt }: { alt: string }) {
  return (
    <div className="safe" role="img" aria-label={alt}>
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
