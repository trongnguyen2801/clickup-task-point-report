// Cloudflare Pages Function (TUỲ CHỌN) — proxy ClickUp dùng một token chung đặt trên server.
// Chỉ hoạt động khi bạn đặt biến môi trường bí mật CLICKUP_TOKEN cho project Pages.
// Khi đó người xem KHÔNG cần nhập token -> BẮT BUỘC bảo vệ trang bằng Cloudflare Access (Zero Trust),
// nếu không ai có link cũng xem được dữ liệu.
// Không đặt CLICKUP_TOKEN thì file này không làm gì: mỗi người tự nhập token trên trang.
const ALLOWED = /^(team|team\/\d+\/space|space\/\d+\/folder|list\/\d+\/task)$/;

export async function onRequestGet({ request, env, params, waitUntil }) {
  const path = (params.path || []).join("/");
  if (path === "__config") return Response.json({ proxy: !!env.CLICKUP_TOKEN }, { headers: { "Cache-Control": "no-store" } });
  if (!env.CLICKUP_TOKEN) return new Response("Proxy chưa được cấu hình", { status: 404 });
  if (!ALLOWED.test(path)) return new Response("Forbidden", { status: 403 });

  const url = new URL(request.url);
  const target = `https://api.clickup.com/api/v2/${path}${url.search}`;
  // cache ngắn tại edge: nhiều người mở cùng lúc chỉ tốn 1 lượt gọi ClickUp
  const cache = caches.default;
  const key = new Request(target + (target.includes("?") ? "&" : "?") + "__edge=1");
  const ttl = Number(env.EDGE_CACHE_SECONDS || 60);
  if (ttl > 0) { const hit = await cache.match(key); if (hit) return hit; }

  const r = await fetch(target, { headers: { Authorization: env.CLICKUP_TOKEN } });
  const headers = new Headers({ "Content-Type": r.headers.get("Content-Type") || "application/json" });
  for (const h of ["x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset"]) if (r.headers.has(h)) headers.set(h, r.headers.get(h));
  headers.set("Cache-Control", r.ok && ttl > 0 ? `public, max-age=${ttl}` : "no-store");
  const resp = new Response(r.body, { status: r.status, headers });
  if (r.ok && ttl > 0) waitUntil(cache.put(key, resp.clone()));
  return resp;
}
