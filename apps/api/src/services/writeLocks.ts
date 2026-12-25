const tails = new Map<string, Promise<void>>();

/** Serialize writes to an interaction scope within the API process. */
export async function locked<T>(keys: string[], run: () => Promise<T>): Promise<T> {
  const unique = [...new Set(keys)].sort();
  const previous = unique.map((key) => tails.get(key));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = Promise.all(previous).then(() => gate);
  unique.forEach((key) => tails.set(key, tail));
  await Promise.all(previous);
  try { return await run(); }
  finally {
    release();
    unique.forEach((key) => { if (tails.get(key) === tail) tails.delete(key); });
  }
}
