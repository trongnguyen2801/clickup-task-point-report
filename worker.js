// worker.js — Cloudflare Worker: phục vụ trang tĩnh trong ./public và (tuỳ chọn) proxy ClickUp dùng token chung.
// Proxy chỉ hoạt động khi đặt secret CLICKUP_TOKEN cho Worker (Settings → Variables and Secrets).
// Khi đó người xem KHÔNG cần nhập token → BẮT BUỘC bật Cloudflare Access cho domain của Worker,
// nếu không ai có link cũng xem được dữ liệu. Không đặt CLICKUP_TOKEN: mỗi người tự nhập token trên trang.
const ALLOWED = /^(team|team\/\d+\/space|space\/\d+\/folder|list\/\w+\/task)$/;
const PREFIX = "/api/clickup/";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith(PREFIX)) return proxy(request, env, ctx, url);
    return env.ASSETS.fetch(request);
  },
};

async function proxy(request, env, ctx, url) {
  const path = url.pathname.slice(PREFIX.length).replace(/\/+$/, "");
  if (path === "__config") return Response.json({ proxy: !!env.CLICKUP_TOKEN }, { headers: { "Cache-Control": "no-store" } });
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  if (!env.CLICKUP_TOKEN) return new Response("Proxy chưa được cấu hình", { status: 404 });
  if (!ALLOWED.test(path)) return new Response("Forbidden", { status: 403 });

  const target = `https://api.clickup.com/api/v2/${path}${url.search}`;
  // cache ngắn tại edge: nhiều người mở cùng lúc chỉ tốn 1 lượt gọi ClickUp (không có tác dụng trên *.workers.dev)
  const ttl = Number(env.EDGE_CACHE_SECONDS ?? 60);
  const cache = caches.default;
  const key = new Request(`${url.origin}/__edge_cache/${path}${url.search}`);
  if (ttl > 0) { const hit = await cache.match(key); if (hit) return hit; }

  const r = await fetch(target, { headers: { Authorization: env.CLICKUP_TOKEN } });
  const headers = new Headers({ "Content-Type": r.headers.get("Content-Type") || "application/json" });
  for (const h of ["x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset"]) if (r.headers.has(h)) headers.set(h, r.headers.get(h));
  headers.set("Cache-Control", r.ok && ttl > 0 ? `public, max-age=${ttl}` : "no-store");
  const resp = new Response(r.body, { status: r.status, headers });
  if (r.ok && ttl > 0) ctx.waitUntil(cache.put(key, resp.clone()));
  return resp;
}
