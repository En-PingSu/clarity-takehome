/** Module resolution hook for preload.mjs: `wrangler` is the fake local ledger. */
const FAKE_WRANGLER = new URL("./fake-wrangler.ts", import.meta.url).href;

export async function resolve(specifier, context, next) {
  if (specifier === "wrangler") return { url: FAKE_WRANGLER, shortCircuit: true };
  return next(specifier, context);
}
