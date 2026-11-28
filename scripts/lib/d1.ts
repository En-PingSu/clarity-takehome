/** Open the same local D1 database that `wrangler dev` serves (state in .wrangler/). */
import { getPlatformProxy } from "wrangler";
import type { Db } from "../../src/obs/db.js";

export async function withLocalD1<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const proxy = await getPlatformProxy<{ DB: unknown }>({ persist: true });
  try {
    return await fn(proxy.env.DB as Db);
  } finally {
    await proxy.dispose();
  }
}
