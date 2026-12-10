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
});
