// Addresses as the app shows and accepts them. Light: no chain code.

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i]!;
  }
  return chk;
}

/** The words of a bech32 string with a good checksum, or null. */
function bech32Words(text: string): { prefix: string; words: number[] } | null {
  const s = text.trim();
  if (s !== s.toLowerCase() || s.length > 200) return null;
  const sep = s.lastIndexOf("1");
  if (sep < 1 || sep + 7 > s.length) return null;
  const prefix = s.slice(0, sep);
  const data: number[] = [];
  for (const c of s.slice(sep + 1)) {
    const v = CHARSET.indexOf(c);
    if (v < 0) return null;
    data.push(v);
  }
  const expand = [...[...prefix].map((c) => c.charCodeAt(0) >> 5), 0, ...[...prefix].map((c) => c.charCodeAt(0) & 31)];
  if (polymod([...expand, ...data]) !== 1) return null;
  return { prefix, words: data.slice(0, -6) };
}

/**
 * A preprod address someone can be paid at: a real bech32 address (its
 * checksum holds) whose payment part is a key, not a script. Money sent to a
 * script's address goes wherever that script lets it, not to a person.
 */
export function isKeyAddress(address: string): boolean {
  const d = bech32Words(address);
  if (!d || d.prefix !== "addr_test" || d.words.length < 2) return false;
  // The header's top 4 bits are the address type; the network (low 4) is 0 on preprod.
  const header = (d.words[0]! << 3) | (d.words[1]! >> 2);
  const type = header >> 4;
  const network = header & 0x0f;
  // Types 0, 2, 4 and 6 are paid to a key; 1, 3, 5 and 7 to a script.
  return network === 0 && [0, 2, 4, 6].includes(type);
}

/** The first 8 characters after "addr_test1" and the last 8: enough to check against what the other person sees. */
export const shortAddress = (address: string) => {
  const head = address.startsWith("addr_test1") ? 18 : 8;
  return address.length > head + 12 ? `${address.slice(0, head)}…${address.slice(-8)}` : address;
};

/** The owner's own name for an address, from the owner's contacts only. */
export const contactName = (contacts: { name: string; address: string }[] | undefined, address: string): string | null =>
  (contacts ?? []).find((c) => c.address === address)?.name ?? null;

/**
 * What a business file would change in the contacts: names that are new, and
 * names that now point to another address (the one to look at twice).
 */
export function contactChanges(now: { name: string; address: string }[] | undefined, next: { name: string; address: string }[] | undefined): { added: string[]; moved: string[] } {
  const before = now ?? [];
  const added: string[] = [];
  const moved: string[] = [];
  for (const c of next ?? []) {
    if (before.some((b) => b.address === c.address)) continue;
    if (before.some((b) => b.name === c.name)) moved.push(c.name);
    else added.push(c.name);
  }
  return { added, moved };
}
