import { type IFetcher, type PlutusScript, serializeData, type UTxO } from "@meshsdk/core";
import { credentialToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "../contract.js";
import { findReferenceScripts, scriptStoreAddress, unpublished } from "./references.js";
import { scriptHashOf, tusdScript } from "./scripts.js";

const owner = "a0".repeat(28);
const stranger = "b0".repeat(28);

function storeOutput(index: number, script: PlutusScript, ownerKeyHash: string | undefined): UTxO {
  return {
    input: { txHash: "c0".repeat(32), outputIndex: index },
    output: {
      address: scriptStoreAddress("preprod"),
      amount: [{ unit: "lovelace", quantity: "5000000" }],
      scriptHash: scriptHashOf(script),
      plutusData:
        ownerKeyHash === undefined
          ? undefined
          : serializeData(credentialToData({ kind: "key", hash: ownerKeyHash }), "Mesh"),
    },
  };
}

const fetcherOf = (utxos: UTxO[]) =>
  ({ fetchAddressUTxOs: async () => utxos }) as unknown as IFetcher;

describe.skipIf(!hasBundledBlueprint())("reference scripts", () => {
  it("uses only the copies the owner holds", async () => {
    const script = tusdScript();
    const theirs = storeOutput(0, script, stranger);
    const noDatum = storeOutput(1, script, undefined);
    const ours = storeOutput(2, script, owner);

    const found = await findReferenceScripts(fetcherOf([theirs, noDatum, ours]), "preprod", [script], owner);
    expect(found.get(scriptHashOf(script))?.input.outputIndex).toBe(2);
  });

  it("counts a script someone else published as not published yet", async () => {
    const script = tusdScript();
    const fetcher = fetcherOf([storeOutput(0, script, stranger)]);
    expect(await unpublished(fetcher, "preprod", [script], owner)).toEqual([script]);
    expect(await unpublished(fetcher, "preprod", [script], stranger)).toEqual([]);
  });

  it("lists a Blockfrost-compatible store by hash, and fetches only the outputs it uses", async () => {
    const script = tusdScript();
    const datum = (key: string) => serializeData(credentialToData({ kind: "key", hash: key }), "Mesh");
    const rows = [
      { tx_hash: "c1".repeat(32), output_index: 0, reference_script_hash: scriptHashOf(script), inline_datum: datum(stranger) },
      { tx_hash: "c2".repeat(32), output_index: 3, reference_script_hash: scriptHashOf(script), inline_datum: datum(owner) },
      { tx_hash: "c3".repeat(32), output_index: 0, reference_script_hash: null, inline_datum: null },
    ];
    const fetched: string[] = [];
    const fetcher = {
      blockfrostCompatible: true,
      get: async (path: string) => (path.endsWith("page=1") ? rows : []),
      fetchUTxOs: async (txHash: string, index?: number) => {
        fetched.push(`${txHash}#${index}`);
        return [storeOutput(index ?? 0, script, owner)].map((u) => ({ ...u, input: { txHash, outputIndex: index ?? 0 } }));
      },
      fetchAddressUTxOs: async () => {
        throw new Error("not used");
      },
    } as unknown as IFetcher;
    const found = await findReferenceScripts(fetcher, "preprod", [script], owner);
    expect(found.get(scriptHashOf(script))?.input).toEqual({ txHash: "c2".repeat(32), outputIndex: 3 });
    expect(fetched).toEqual([`${"c2".repeat(32)}#3`]);
  });

  it("reads a store that never received anything as empty", async () => {
    const fetcher = {
      blockfrostCompatible: true,
      get: async () => {
        throw JSON.stringify({ data: {}, status: 404 });
      },
    } as unknown as IFetcher;
    expect(await findReferenceScripts(fetcher, "preprod", [tusdScript()], owner)).toEqual(new Map());
  });
});
