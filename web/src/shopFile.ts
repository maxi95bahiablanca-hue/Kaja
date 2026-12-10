// The shop as the browser remembers it: the plans of its safe and pocket and
// its pause flag. Everything in it is public chain data; it re-derives every
// address and script. Kept in localStorage and downloadable as a file.
import type { PocketPlan, SafePlan, SettingsDeployment } from "kaja-off-chain";

export type ShopFile = {
  /** 2: the safe carries the subscription. Shops of version 1 belong to an earlier deployment. */
  version: 2;
  network: string;
  safe: SafePlan;
  pocket: PocketPlan;
  pause: SettingsDeployment;
  /** While a shop is being created: whether the first deposit was made. */
  deposited?: boolean;
};

const KEY = "kaja.shop.v2";

/** JSON with bigints kept as `{"$bigint": "123"}`. */
export const toJson = (shop: ShopFile): string =>
  JSON.stringify(shop, (_k, v) => (typeof v === "bigint" ? { $bigint: v.toString() } : v), 2);

export function fromJson(text: string): ShopFile {
  const shop = JSON.parse(text, (_k, v) =>
    v !== null && typeof v === "object" && typeof v.$bigint === "string" ? BigInt(v.$bigint) : v,
  ) as ShopFile;
  if (shop?.version !== 2 || !shop.safe || !shop.pocket || !shop.pause) {
    throw new Error("This is not a Kaja shop file");
  }
  return shop;
}

export function loadShop(storage: Pick<Storage, "getItem"> = localStorage): ShopFile | null {
  try {
    const text = storage.getItem(KEY);
    return text ? fromJson(text) : null;
  } catch {
    return null;
  }
}

export function saveShop(shop: ShopFile | null, storage: Pick<Storage, "setItem" | "removeItem"> = localStorage): void {
  try {
    if (shop) storage.setItem(KEY, toJson(shop));
    else storage.removeItem(KEY);
  } catch {
    // Private windows can refuse storage; the downloadable file still works.
  }
}

const DRAFT = "kaja.shop-draft.v2";

/** A shop being created: what is already on chain or planned. */
export function loadDraft(storage: Pick<Storage, "getItem"> = localStorage): Partial<ShopFile> | null {
  try {
    const text = storage.getItem(DRAFT);
    return text ? (JSON.parse(text, (_k, v) => (v !== null && typeof v === "object" && typeof v.$bigint === "string" ? BigInt(v.$bigint) : v)) as Partial<ShopFile>) : null;
  } catch {
    return null;
  }
}

export function saveDraft(draft: Partial<ShopFile> | null, storage: Pick<Storage, "setItem" | "removeItem"> = localStorage): void {
  try {
    if (draft) storage.setItem(DRAFT, JSON.stringify(draft, (_k, v) => (typeof v === "bigint" ? { $bigint: v.toString() } : v)));
    else storage.removeItem(DRAFT);
  } catch {
    // Without storage, an interrupted creation starts again.
  }
}
