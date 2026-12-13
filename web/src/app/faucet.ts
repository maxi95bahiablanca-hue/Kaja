// Asking the site's faucet for test funds. Light: no chain code, so it can be tested.
import { timeoutSignal } from "./timeout";


type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/**
 * One request for test funds: a top-up when asked for one, and when the
 * faucet will not top up this address (it was funded on another day, say: a
 * visitor coming back), the first-visit payment instead, under its own limits.
 */
export async function askFaucet(
  fetchFn: Fetch,
  faucetUrl: string,
  address: string,
  topup: boolean,
  sleep: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<string> {
  const post = async (url: string) => {
    // Never waited for forever: the faucet answers within its own limits, or this gives up.
    const response = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }), signal: timeoutSignal(150_000) });
    const body = ((await response.json().catch(() => ({}))) ?? {}) as { txHash?: string; error?: string };
    return { response, body };
  };
  const base = faucetUrl.replace(/\/$/, "");
  let { response, body } = await post(topup ? `${base}/topup` : faucetUrl);
  if (topup && !response.ok && /funded today/.test(body.error ?? "")) ({ response, body } = await post(faucetUrl));
  // A top-up asked for too soon after the last one: waited for (a couple of minutes at most), then asked once more.
  const soon = topup && !response.ok ? /every \d+ minutes: try again in (\d+) min/.exec(body.error ?? "") : null;
  if (soon && Number(soon[1]) <= 3) {
    await sleep(Number(soon[1]) * 60_000 + 2_000);
    ({ response, body } = await post(`${base}/topup`));
  }
  if (!response.ok || !body.txHash) throw Object.assign(new Error(body.error ?? `HTTP ${response.status}`), { kajaCode: "faucet", status: response.status });
  return body.txHash;
}
