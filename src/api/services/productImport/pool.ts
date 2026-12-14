export type PoolOutcome<R> = { status: 'done'; value: R } | { status: 'failed' | 'skipped' };

/**
 * Roda `worker` em até `limit` itens ao mesmo tempo, na ordem da lista.
 * Item que ainda não começou depois de `stopAt` vira `skipped` (sem tempo); erro antes disso, `failed`.
 */
export async function runPool<T, R>(
  items: readonly T[],
  limit: number,
  stopAt: number,
  worker: (item: T) => Promise<R>,
): Promise<PoolOutcome<R>[]> {
  const outcomes: PoolOutcome<R>[] = new Array(items.length);
  let next = 0;

  const lane = async () => {
    while (next < items.length) {
      const index = next++;
      if (Date.now() >= stopAt) {
        outcomes[index] = { status: 'skipped' };
        continue;
      }
      try {
        outcomes[index] = { status: 'done', value: await worker(items[index]) };
      } catch {
        outcomes[index] = { status: Date.now() >= stopAt ? 'skipped' : 'failed' };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return outcomes;
}
