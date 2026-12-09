// Throwaway latency probe: forwards a POST body to Clef and reports the time spent inside env.AI.run.
// Date.now() in Workers advances across I/O, so the difference is the model call's wall time seen from the edge.
export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("POST JSON body required", { status: 405 });
    const body = await request.json();
    const started = Date.now();
    try {
      const answer = await env.AI.run("@cf/cloudflare/clef", body);
      return Response.json({ ok: true, ai_ms: Date.now() - started, answer, colo: request.cf?.colo ?? null });
    } catch (error) {
      return Response.json({ ok: false, ai_ms: Date.now() - started, error: String(error?.message ?? error) }, { status: 502 });
    }
  },
};
