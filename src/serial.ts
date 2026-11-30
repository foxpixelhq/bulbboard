/**
 * Queues for work that must not overlap: each piece starts once the one before it has settled, failed
 * or not, and a failure goes to its own caller only. A store that reads its state, changes it and
 * writes it back runs that through one, so two changes at once cannot both start from the same state,
 * and its writes reach the disk in the order they were made (two writeAtomically calls that overlap
 * may finish in either order and leave the older state in the file). The pattern of SessionCleanup's
 * #chain, shared.
 */
export type Serial = <T>(work: () => Promise<T>) => Promise<T>;
export type SerialPer<K> = <T>(key: K, work: () => Promise<T>) => Promise<T>;

/** A queue per key: work under one key waits only for earlier work under the same key. */
export function serialPer<K>(): SerialPer<K> {
  const tails = new Map<K, Promise<unknown>>();
  return <T>(key: K, work: () => Promise<T>): Promise<T> => {
    const turn = (tails.get(key) ?? Promise.resolve()).then(work);
    const tail = turn.then(
      () => undefined,
      () => undefined,
    );
    tails.set(key, tail);
    // A key with nothing queued any more is forgotten.
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return turn;
  };
}

/** One queue. */
export function serial(): Serial {
  const queue = serialPer<null>();
  return (work) => queue(null, work);
}
