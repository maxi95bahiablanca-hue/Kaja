// Asking the site's faucet for test funds. Light: no chain code, so it can be tested.
import { timeoutSignal } from "./timeout";


type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/**
 * One request for test funds: a top-up when asked for one, and when the
 * faucet will not top up this address (it was funded on another day, say: a
 * visitor coming back), the first-visit payment instead, under its own limits.
 */
export async function askFaucet(fetchFn: Fetch, faucetUrl: string, address: string, topup: boolean): Promise<string> {
  const post = async (url: string) => {
    // Never waited for forever: the faucet answers within its own limits, or this gives up.
    const response = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }), signal: timeoutSignal(150_000) });
    const body = ((await response.json().catch(() => ({}))) ?? {}) as { txHash?: string; error?: string };
    return { response, body };
  };
  const base = faucetUrl.replace(/\/$/, "");
  let { response, body } = await post(topup ? `${base}/topup` : faucetUrl);
  if (topup && !response.ok && /funded today/.test(body.error ?? "")) ({ response, body } = await post(faucetUrl));
  if (!response.ok || !body.txHash) throw Object.assign(new Error(body.error ?? `HTTP ${response.status}`), { kajaCode: "faucet", status: response.status });
  return body.txHash;
}
