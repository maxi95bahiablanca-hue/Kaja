// Reaching a public network from Node or a browser. Browser-safe.
import { BlockfrostProvider, type IFetcher } from "@meshsdk/core";

/**
 * A Blockfrost-compatible provider at `url` whose key travels in the
 * `project_id` header, never in the URL: Mesh's custom-endpoint mode sends no
 * key, so it goes in as a default header of the provider's HTTP client.
 * Demeter's keys work with or without their `dmtr_` prefix.
 */
export function blockfrostProvider(url: string, projectId?: string, opts: { maxRetries?: number } = {}): BlockfrostProvider {
  const provider = new BlockfrostProvider(url);
  const http = (provider as unknown as { _axiosInstance: AxiosLike })._axiosInstance;
  if (projectId) http.defaults.headers.common.project_id = projectId.replace(/^dmtr_/, "");
  retryWhenThrottled(http, opts.maxRetries ?? 8);
  strictAddressUtxos(provider, http);
  return provider;
}

/**
 * Mesh's own read of an address answers an empty list when the provider
 * fails (a 429 after its retries, a 5xx): a safe would look gone, a pocket
 * closed, a link received. This one throws instead, and stops at a page with
 * fewer than 100 entries (no extra empty page).
 */
function strictAddressUtxos(provider: BlockfrostProvider, http: AxiosLike): void {
  const toUTxO = (provider as unknown as { toUTxO: (u: unknown, h: string) => Promise<unknown> }).toUTxO.bind(provider);
  (provider as unknown as { fetchAddressUTxOs: (a: string, asset?: string) => Promise<unknown[]> }).fetchAddressUTxOs = async (address: string, asset?: string) => {
    const base = `addresses/${address}/utxos${asset ? `/${asset}` : ""}`;
    const all: unknown[] = [];
    for (let page = 1; ; page++) {
      let data: { tx_hash: string }[];
      try {
        const r = (await http.get(`${base}?page=${page}`)) as { data: { tx_hash: string }[]; status: number };
        data = r.data;
      } catch (error) {
        // Not found is an address never paid: empty. Anything else is an error, said as such.
        if ((error as { response?: { status?: number } })?.response?.status === 404) return all;
        throw error;
      }
      if (!Array.isArray(data)) throw new Error(`The provider's answer for ${address.slice(0, 20)}… is not a list`);
      all.push(...(await Promise.all(data.map((u) => toUTxO(u, u.tx_hash)))));
      if (data.length < 100) return all;
    }
  };
}

type AxiosLike = {
  defaults: { headers: { common: Record<string, string> } };
  get: (url: string) => Promise<unknown>;
  interceptors: { response: { use: (ok: (r: unknown) => unknown, fail: (e: unknown) => unknown) => void } };
  request: (config: unknown) => Promise<unknown>;
};

/**
 * Free provider plans limit requests per second and answer 429 beyond that.
 * Wait and try again (up to 8 times, backing off), so a burst of reads (a
 * transaction build reads many UTxOs) slows down instead of failing.
 */
function retryWhenThrottled(http: AxiosLike, maxRetries: number): void {
  http.interceptors.response.use(
    (response) => response,
    async (error) => {
      const e = error as { response?: { status?: number; headers?: Record<string, string> }; config?: { __retries?: number } };
      const config = e.config;
      if (e.response?.status !== 429 || config === undefined) throw error;
      const tries = (config.__retries ?? 0) + 1;
      if (tries > maxRetries) throw error;
      config.__retries = tries;
      // The provider's own Retry-After when it gives one; else backing off, with some jitter (pages of one app do not retry together).
      const after = Number(e.response.headers?.["retry-after"]);
      const base = Number.isFinite(after) && after > 0 ? after * 1000 : 500 * 2 ** (tries - 1);
      await pause(base + Math.floor(Math.random() * 400));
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
