// Reaching a public network from Node or a browser. Browser-safe.
import { BlockfrostProvider, type IFetcher } from "@meshsdk/core";

/**
 * A Blockfrost-compatible provider at `url` whose key travels in the
 * `project_id` header, never in the URL: Mesh's custom-endpoint mode sends no
 * key, so it goes in as a default header of the provider's HTTP client.
 * Demeter's keys work with or without their `dmtr_` prefix.
 */
export function blockfrostProvider(url: string, projectId?: string): BlockfrostProvider {
  const provider = new BlockfrostProvider(url);
  const http = (provider as unknown as { _axiosInstance: AxiosLike })._axiosInstance;
  if (projectId) http.defaults.headers.common.project_id = projectId.replace(/^dmtr_/, "");
  retryWhenThrottled(http);
  return provider;
}

type AxiosLike = {
  defaults: { headers: { common: Record<string, string> } };
  interceptors: { response: { use: (ok: (r: unknown) => unknown, fail: (e: unknown) => unknown) => void } };
  request: (config: unknown) => Promise<unknown>;
};

/**
 * Free provider plans limit requests per second and answer 429 beyond that.
 * Wait and try again (up to 8 times, backing off), so a burst of reads (a
 * transaction build reads many UTxOs) slows down instead of failing.
 */
function retryWhenThrottled(http: AxiosLike): void {
  http.interceptors.response.use(
    (response) => response,
    async (error) => {
      const e = error as { response?: { status?: number; headers?: Record<string, string> }; config?: { __retries?: number } };
      const config = e.config;
      if (e.response?.status !== 429 || config === undefined) throw error;
      const tries = (config.__retries ?? 0) + 1;
      if (tries > 8) throw error;
      config.__retries = tries;
      const after = Number(e.response.headers?.["retry-after"]);
      await pause(Number.isFinite(after) && after > 0 ? after * 1000 : 500 * 2 ** (tries - 1));
      return http.request(config);
    },
  );
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Wait until the provider shows a transaction's outputs, and every address it
 * pays lists them (an indexer can confirm a transaction before its address
 * index catches up, and the next transaction would read a spent wallet or
 * Settings UTxO). `skip` names addresses not worth listing, such as the
 * shared script store.
 */
export async function awaitTx(
  fetcher: IFetcher,
  txHash: string,
  opts: { skip?: string[]; timeoutMs?: number } = {},
): Promise<void> {
  const deadline = Date.now() + (opts.timeoutMs ?? 300_000);
  let pending: Set<string> | undefined;
  // A block takes about 20 s: ask after a few seconds, then less and less often.
  let wait = 4_000;
  await pause(wait);
  while (Date.now() < deadline) {
    try {
      if (pending === undefined) {
        const outputs = await fetcher.fetchUTxOs(txHash);
        if (outputs.length > 0) {
          pending = new Set(outputs.map((u) => u.output.address).filter((a) => !opts.skip?.includes(a)));
        }
      }
      if (pending !== undefined) {
        for (const address of [...pending]) {
          if ((await fetcher.fetchAddressUTxOs(address)).some((u) => u.input.txHash === txHash)) pending.delete(address);
        }
        if (pending.size === 0) return;
      }
    } catch {
      // Not indexed yet.
    }
    wait = Math.min(Math.round(wait * 1.4), 10_000);
    await pause(wait);
  }
  throw new Error(`Transaction ${txHash} was not confirmed in time`);
}
