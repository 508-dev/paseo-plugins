// Some mobile JS runtimes lack Array.prototype.toSorted. Never sort cached RPC data in place.
export function sorted<T>(items: Iterable<T>, compare: (a: T, b: T) => number): T[] {
  // oxlint-disable-next-line unicorn/no-array-sort
  return Array.from(items).sort(compare);
}
