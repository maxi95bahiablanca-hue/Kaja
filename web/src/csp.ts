// The Content-Security-Policy for a build, from its settings (README, Hosting).
// Light: used by vite.config.ts and tested on its own.

/** Where the app reads the chain from when nothing else is set: Koios, directly. */
export const KOIOS_PREPROD = "https://preprod.koios.rest";
/** Sign-in with Google through UTXOS (VITE_UTXOS_PROJECT_ID): its pages and API. */
export const UTXOS_ORIGINS = ["https://utxos.dev", "https://*.utxos.dev"];

const originOf = (url: string) => {
  try {
    return /^https?:\/\//.test(url) ? new URL(url).origin : null;
  } catch {
    return null;
  }
};

/**
 * Scripts only from the site itself (and the WebAssembly the wallet code
 * compiles), fonts from Google Fonts, no framing of the site; connections to
 * the site and to whatever the build reads from elsewhere: a chain or Koios
 * URL on another origin, Koios itself when the build names nothing, and UTXOS
 * when its sign-in is set up (which also opens its pages in a frame).
 */
export function cspFor(env: { chainUrl?: string; koiosUrl?: string; faucetUrl?: string; utxosProjectId?: string } = {}): string {
  const chain = (env.chainUrl ?? "").trim();
  const koios = (env.koiosUrl ?? "").trim();
  const connect = new Set(["'self'"]);
  for (const u of [chain, koios, (env.faucetUrl ?? "").trim()]) {
    const o = originOf(u);
    if (o) connect.add(o);
  }
  if (!chain && !koios) connect.add(KOIOS_PREPROD);
  const utxos = (env.utxosProjectId ?? "").trim() !== "";
  if (utxos) for (const o of UTXOS_ORIGINS) connect.add(o);
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval'${utxos ? ` ${UTXOS_ORIGINS.join(" ")}` : ""}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    `connect-src ${[...connect].join(" ")}`,
    ...(utxos ? [`frame-src ${UTXOS_ORIGINS.join(" ")}`] : []),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
