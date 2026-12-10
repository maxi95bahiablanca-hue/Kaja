// Reference scripts. A pocket's spend runs the library's smart wallet and
// every rule, and those scripts together are larger than a transaction may be,
// so each is published once in an output of the `script_store` validator and
// transactions refer to it. The outputs hold the owner's ADA and only the
// owner can spend them. Browser-safe: no Node-only imports.
import {
  applyParamsToScript,
  BlockfrostProvider,
  deserializeDatum,
  type IFetcher,
  mint,
  type NetworkInput,
  networkConfig,
  output,
  type PartEntry,
  type PlutusScript,
  resolveScriptHash,
  serializePlutusScript,
  type TxPart,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";
import { credentialToData } from "@contracts-library/meshjs";

import { bundledBlueprint, findValidator, LANGUAGE_VERSION } from "../contract.js";

/** The most script bytes one publishing transaction carries, well under the 16 KiB limit. */
export const MAX_SCRIPT_BYTES_PER_TX = 12_000;

export function scriptStoreScript(): PlutusScript {
  if (bundledBlueprint === null) throw new Error("No blueprint was bundled into this build");
  return {
    code: applyParamsToScript(findValidator(bundledBlueprint, "kaja/script_store.script_store.spend"), []),
    version: LANGUAGE_VERSION,
  };
}

export function scriptStoreAddress(network: NetworkInput): string {
  return serializePlutusScript(scriptStoreScript(), undefined, networkConfig(network).networkId)
    .address;
}

export const scriptBytes = (script: PlutusScript): number => script.code.length / 2;

/** Group scripts into batches that each fit one publishing transaction. */
export function batches(scripts: PlutusScript[]): PlutusScript[][] {
  const out: PlutusScript[][] = [];
  let current: PlutusScript[] = [];
  let size = 0;
  for (const script of scripts) {
    const bytes = scriptBytes(script);
    if (current.length > 0 && size + bytes > MAX_SCRIPT_BYTES_PER_TX) {
      out.push(current);
      current = [];
      size = 0;
    }
    current.push(script);
    size += bytes;
  }
  if (current.length > 0) out.push(current);
  return out;
}

/** One output per script at the store, owned by `ownerKeyHash`. */
export function publishParts(
  scripts: PlutusScript[],
  ownerKeyHash: string,
  network: NetworkInput,
): PartEntry[] {
  const address = scriptStoreAddress(network);
  const datum = credentialToData({ kind: "key", hash: ownerKeyHash });
  return scripts.map((script) =>
    output({ address, value: {}, datum: { type: "inline", data: datum }, scriptRef: script }),
  );
}

const hashOf = (script: PlutusScript) => resolveScriptHash(script.code, script.version);

/** Whether an inline datum (CBOR hex) names `ownerKeyHash` as the owner. */
function namesOwner(datumCbor: string | undefined, ownerKeyHash: string): boolean {
  if (datumCbor === undefined) return false;
  try {
    const datum = deserializeDatum(datumCbor);
    return Number(datum.constructor) === 0 && datum.fields?.[0]?.bytes === ownerKeyHash;
  } catch {
    return false;
  }
}

/** A store output, as listed: where it is, its reference script's hash, its datum. */
type Listed = { txHash: string; outputIndex: number; scriptHash?: string; datum?: string; utxo?: UTxO };

type BlockfrostUtxo = {
  tx_hash: string;
  output_index: number;
  reference_script_hash: string | null;
  inline_datum: string | null;
};

/**
 * The store's outputs. A Blockfrost-compatible provider (Blockfrost, Demeter,
 * Yaci) is asked for the plain listing, which names each output's reference script by
 * hash: the store holds every wallet's scripts, and fetching all their bytes
 * on every call is slow and trips rate limits. Errors are thrown, not read as
 * "nothing there". Other providers list full UTxOs.
 */
async function listStore(fetcher: IFetcher, address: string): Promise<Listed[]> {
  const blockfrostLike =
    fetcher instanceof BlockfrostProvider ||
    fetcher instanceof YaciProvider ||
    (fetcher as { blockfrostCompatible?: boolean }).blockfrostCompatible === true;
  const get = (fetcher as { get?: (path: string) => Promise<unknown> }).get;
  if (!blockfrostLike || typeof get !== "function") {
    return (await fetcher.fetchAddressUTxOs(address)).map((utxo) => ({
      txHash: utxo.input.txHash,
      outputIndex: utxo.input.outputIndex,
      scriptHash: utxo.output.scriptHash,
      datum: utxo.output.plutusData,
      utxo,
    }));
  }
  const listed: Listed[] = [];
  for (let page = 1; ; page++) {
    let rows: BlockfrostUtxo[];
    try {
      rows = (await get.call(fetcher, `addresses/${address}/utxos?page=${page}`)) as BlockfrostUtxo[];
    } catch (error) {
      // An address that never received anything is a 404.
      if (page === 1 && /"status":\s*404/.test(typeof error === "string" ? error : String((error as Error)?.message))) {
        return [];
      }
      throw error;
    }
    if (!Array.isArray(rows) || rows.length === 0) return listed;
    for (const row of rows) {
      listed.push({
        txHash: row.tx_hash,
        outputIndex: row.output_index,
        scriptHash: row.reference_script_hash ?? undefined,
        datum: row.inline_datum ?? undefined,
      });
    }
  }
}

/**
 * One output of a transaction. A cache in front of a public indexer can answer
 * 404 for a few seconds after the transaction is indexed: try a few times.
 */
async function readOutput(fetcher: IFetcher, txHash: string, outputIndex: number): Promise<UTxO | undefined> {
  for (let attempt = 1; ; attempt++) {
    try {
      const found = (await fetcher.fetchUTxOs(txHash, outputIndex)).find((u) => u.input.outputIndex === outputIndex);
      if (found !== undefined || attempt >= 5) return found;
    } catch (error) {
      if (attempt >= 5) throw error;
    }
    await new Promise((r) => setTimeout(r, 3_000));
  }
}

/**
 * Wait until every one of `scripts` is published by `ownerKeyHash` and
 * visible to the indexer, which can list an address's new outputs a little
 * after it confirms the transaction.
 */
export async function awaitReferenceScripts(
  fetcher: IFetcher,
  network: NetworkInput,
  scripts: PlutusScript[],
  ownerKeyHash: string,
  timeoutMs = 300_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await findReferenceScripts(fetcher, network, scripts, ownerKeyHash).catch(() => new Map());
    if (found.size === scripts.length) return;
    if (Date.now() > deadline) {
      throw new Error(`Only ${found.size} of ${scripts.length} reference scripts are visible on chain yet; try again shortly`);
    }
    await new Promise((r) => setTimeout(r, 5_000));
  }
}

/**
 * The store's outputs, owned by `ownerKeyHash`, holding each of `scripts` as a
 * reference script, by script hash. Copies that someone else owns are ignored:
 * their owner could spend them at any moment.
 */
export async function findReferenceScripts(
  fetcher: IFetcher,
  network: NetworkInput,
  scripts: PlutusScript[],
  ownerKeyHash: string,
): Promise<Map<string, UTxO>> {
  const wanted = new Set(scripts.map(hashOf));
  const chosen = new Map<string, Listed>();
  for (const out of await listStore(fetcher, scriptStoreAddress(network))) {
    const hash = out.scriptHash;
    if (hash !== undefined && wanted.has(hash) && !chosen.has(hash) && namesOwner(out.datum, ownerKeyHash)) {
      chosen.set(hash, out);
    }
  }
  const found = new Map<string, UTxO>();
  for (const [hash, out] of chosen) {
    const utxo = out.utxo ?? (await readOutput(fetcher, out.txHash, out.outputIndex));
    if (utxo === undefined) throw new Error(`The reference output ${out.txHash}#${out.outputIndex} could not be read`);
    found.set(hash, inlineDatumOnly(utxo));
  }
  return found;
}

/** The scripts of `scripts` that no store output of `ownerKeyHash` holds yet. */
export async function unpublished(
  fetcher: IFetcher,
  network: NetworkInput,
  scripts: PlutusScript[],
  ownerKeyHash: string,
): Promise<PlutusScript[]> {
  const found = await findReferenceScripts(fetcher, network, scripts, ownerKeyHash);
  return scripts.filter((s) => !found.has(hashOf(s)));
}

/**
 * The UTxO without its datum hash when it carries an inline datum. The hash is
 * redundant then, and some indexers (Yaci Store) report one that is not the
 * hash of the datum bytes they return, which Mesh refuses.
 */
export function inlineDatumOnly(utxo: UTxO): UTxO {
  if (utxo.output.plutusData === undefined) return utxo;
  return { ...utxo, output: { ...utxo.output, dataHash: undefined } };
}

export function flatten(parts: PartEntry[]): TxPart[] {
  return parts.flatMap((part): TxPart[] =>
    Array.isArray(part) ? flatten(part) : part ? [part as TxPart] : [],
  );
}

type Witnessed = TxPart & { witness?: { script?: { type: string; scriptHash?: string } } };

/** How Mesh describes a script read from `utxo`'s reference script. */
function referenceSource(utxo: UTxO) {
  const part = mint.plutus({
    script: { reference: utxo },
    redeemer: { data: 0 },
    assets: { "": 1n },
  }) as Witnessed;
  return part.witness!.script!;
}

/**
 * The same parts, with every attached script that one of `refs` holds read
 * from that reference output instead.
 */
export function withReferenceScripts(parts: PartEntry[], refs: Map<string, UTxO>): TxPart[] {
  return flatten(parts).map((part) => {
    const script = (part as Witnessed).witness?.script;
    const ref = script?.type === "attached" ? refs.get(script.scriptHash!) : undefined;
    if (ref === undefined) return part;
    const witnessed = part as Witnessed;
    return { ...witnessed, witness: { ...witnessed.witness, script: referenceSource(ref) } } as TxPart;
  });
}
