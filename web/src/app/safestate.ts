// Reading a safe's state without failing on a safe of an earlier version.

/**
 * Whether the safe is outdated, and its subscription state when it is not.
 * An earlier version's safe may hold no state this version reads: it is said
 * outdated (with the way to open a new one), never a failed read.
 */
export function readSafeState<T>(outdated: () => boolean, read: () => T): { outdated: boolean; sub: T | null } {
  let old = false;
  try {
    old = outdated();
  } catch {
    old = true;
  }
  if (old) return { outdated: true, sub: null };
  try {
    return { outdated: false, sub: read() };
  } catch {
    return { outdated: true, sub: null };
  }
}
