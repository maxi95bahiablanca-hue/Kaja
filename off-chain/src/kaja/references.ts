// Reference scripts. A pocket's spend runs the library's smart wallet and
// every rule, and those scripts together are larger than a transaction may be,
// so each is published once in an output of the `script_store` validator and
// transactions refer to it. The outputs hold the owner's ADA and only the
// owner can spend them. Browser-safe: no Node-only imports.
import {
  applyParamsToScript,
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

/** Whether a store output's datum names `ownerKeyHash` as its owner. */
function ownedBy(utxo: UTxO, ownerKeyHash: string): boolean {
  if (utxo.output.plutusData === undefined) return false;
  try {
    const datum = deserializeDatum(utxo.output.plutusData);
    return Number(datum.constructor) === 0 && datum.fields?.[0]?.bytes === ownerKeyHash;
  } catch {
    return false;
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
  const found = new Map<string, UTxO>();
  for (const utxo of await fetcher.fetchAddressUTxOs(scriptStoreAddress(network))) {
    const hash = utxo.output.scriptHash;
    if (hash !== undefined && wanted.has(hash) && !found.has(hash) && ownedBy(utxo, ownerKeyHash)) {
      found.set(hash, inlineDatumOnly(utxo));
    }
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
