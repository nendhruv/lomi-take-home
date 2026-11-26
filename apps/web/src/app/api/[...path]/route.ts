/**
 * Runtime proxy: browser → /api/* → API service. Read API_URL at request time (not build time),
 * so one image works in docker compose (http://api:4000) and locally (http://localhost:4000).
 */
const API_URL = () => process.env.API_URL ?? "http://localhost:4000";

async function proxy(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const url = new URL(req.url);
  const target = `${API_URL()}/${path.map(encodeURIComponent).join("/")}${url.search}`;
  const headers = new Headers();
  const contentType = req.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
      // Required by Node's fetch when streaming a request body (multipart uploads).
      duplex: "half",
      cache: "no-store",
    } as RequestInit);
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return Response.json({ error: { code: "api_unreachable", message: "The API is not reachable." } }, { status: 502 });
  }
}

export const dynamic = "force-dynamic";
export { proxy as GET, proxy as POST };
