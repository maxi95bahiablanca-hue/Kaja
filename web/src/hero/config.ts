// What the scroll-driven hero shows: a WebP frame sequence drawn on a canvas,
// one frame per scroll position (frame 1 the closed safe, the last one the
// safe opened in layers). The frames were rendered from a short video the
// team generated with Grok (xAI). Set HERO_FRAMES to null to show the SVG
// layers in ./ExplodedSafe instead; they are also the fallback when the
// frames cannot load.
export type FrameSequence = {
  /** How many frames there are. */
  count: number;
  /** The URL of frame `i` (0-based). */
  url: (i: number) => string;
  width: number;
  height: number;
};

export const HERO_FRAMES: FrameSequence | null = {
  count: 73,
  url: (i) => `/hero/f${String(i + 1).padStart(3, "0")}.webp`,
  width: 540,
  height: 810,
};
