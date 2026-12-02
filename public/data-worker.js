// data-worker.js — chạy trong Web Worker: gọi ClickUp API song song, xử lý task thành dòng gọn.
// Giao diện (app.js) không bao giờ phải chờ mạng hay parse JSON lớn.
"use strict";

const S = { base: "https://api.clickup.com/api/v2", token: "", conc: 6, active: 0, queue: [], pauseUntil: 0, cfg: {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fold = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().trim();
const normField = s => fold(s).replace(/[\s_\-]/g, "");
const nfc = s => String(s || "").normalize("NFC").trim();

class ApiError extends Error { constructor(msg, code) { super(msg); this.code = code; } }

// ---------------- hàng đợi request có giới hạn song song + tôn trọng rate limit ----------------
function schedule(fn) {
  return new Promise((resolve, reject) => { S.queue.push({ fn, resolve, reject }); pump(); });
}
function pump() {
  while (S.active < S.conc && S.queue.length) {
    const job = S.queue.shift();
    S.active++;
    job.fn().then(job.resolve, job.reject).finally(() => { S.active--; pump(); });
  }
}

async function api(path, params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) qs.append(k, String(v));
  const url = S.base + path + (qs.toString() ? "?" + qs : "");
  return schedule(async () => {
    for (let attempt = 0; attempt < 7; attempt++) {
      const wait = S.pauseUntil - Date.now();
      if (wait > 0) await sleep(wait);
      let r;
      try {
        r = await fetch(url, { headers: S.token ? { Authorization: S.token } : {} });
      } catch (e) {
        if (attempt < 3) { await sleep(800 * (attempt + 1)); continue; }
        throw new ApiError("Không kết nối được ClickUp. Kiểm tra mạng rồi thử lại.", "network");
      }
      const remaining = Number(r.headers.get("x-ratelimit-remaining"));
      const reset = Number(r.headers.get("x-ratelimit-reset"));
      if (r.status === 429) {
        const ms = reset ? Math.max(1000, reset * 1000 - Date.now() + 300) : 4000 * (attempt + 1);
        S.pauseUntil = Date.now() + Math.min(ms, 65000);
        postMessage({ type: "status", text: `ClickUp giới hạn tốc độ — chờ ${Math.ceil(Math.min(ms, 65000) / 1000)}s...` });
        continue;
      }
      if (r.headers.has("x-ratelimit-remaining") && remaining <= 3 && reset) S.pauseUntil = Math.max(S.pauseUntil, reset * 1000 + 300);
      if (r.status === 401) throw new ApiError("Token không hợp lệ hoặc đã hết hạn (ClickUp báo 401). Hãy nhập token mới.", 401);
      if (!r.ok) {
        if (r.status >= 500 && attempt < 3) { await sleep(1000 * (attempt + 1)); continue; }
        let msg = ""; try { msg = (await r.text()).slice(0, 200); } catch (e) {}
        throw new ApiError(`ClickUp lỗi ${r.status} tại ${path}: ${msg}`, r.status);
      }
      return r.json();
    }
    throw new ApiError("Bị ClickUp giới hạn tốc độ quá nhiều lần, hãy thử lại sau ít phút.", 429);
  });
}

// ---------------- tìm các list tháng ----------------
const MONTH_RE = /thang\s*(\d{1,2})\b/;
const QUARTER_RE = /q\s*([1-4])\s*[-_/ .]\s*(\d{4})/;

async function discover() {
  const teams = (await api("/team")).teams || [];
  let space = null, team = null; const names = [];
  for (const t of teams) {
    const sps = (await api(`/team/${t.id}/space`, { archived: false })).spaces || [];
    for (const sp of sps) {
      names.push(sp.name);
      if (!space && fold(sp.name) === fold(S.cfg.space)) { space = sp; team = t; }
    }
  }
  if (!space) throw new ApiError(`Không thấy space "${S.cfg.space}". Token này thấy: ${names.join(", ") || "(không có space nào)"}`, "space");
  const folders = (await api(`/space/${space.id}/folder`, { archived: false })).folders || [];
  const months = [];
  for (const f of folders) {
    const q = QUARTER_RE.exec(fold(f.name));
    if (!q) continue;
    const year = +q[2];
    for (const l of f.lists || []) {
      const m = MONTH_RE.exec(fold(l.name));
      if (!m || +m[1] < 1 || +m[1] > 12) continue;
      const key = `${year}-${String(+m[1]).padStart(2, "0")}`;
      if (key < S.cfg.minMonth) continue;
      months.push({ key, label: `${String(+m[1]).padStart(2, "0")}/${year}`, listId: l.id, name: `${nfc(f.name)} / ${nfc(l.name)}` });
    }
  }
  months.sort((a, b) => a.key.localeCompare(b.key));
  return { team: { id: team.id, name: nfc(team.name) }, space: { id: space.id, name: nfc(space.name) }, months };
}

// ---------------- đọc custom field (cache theo field id) ----------------
const fieldKind = new Map();   // field id -> "tp" | "pid" | null
const optMaps = new Map();     // field id -> Map(option id/orderindex -> name)
function kindOf(cf) {
  let k = fieldKind.get(cf.id);
  if (k === undefined) {
    const n = normField(cf.name);
    k = n === normField(S.cfg.pointsField) ? "tp" : n === normField(S.cfg.projectField) ? "pid" : null;
    fieldKind.set(cf.id, k);
  }
  return k;
}
function optName(cf, v) {
  let mp = optMaps.get(cf.id);
  if (!mp) {
    mp = new Map();
    for (const o of (cf.type_config && cf.type_config.options) || []) {
      const name = nfc(o.name || o.label);
      mp.set(String(o.id), name);
      if (o.orderindex !== undefined && !mp.has("#" + o.orderindex)) mp.set("#" + o.orderindex, name);
    }
    optMaps.set(cf.id, mp);
  }
  return mp.get(String(v)) || mp.get("#" + v) || String(v);
}
function cfText(cf) {
  const v = cf.value;
  if (v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)) return null;
  if (cf.type === "drop_down") return optName(cf, v);
  if (cf.type === "labels") return (Array.isArray(v) ? v : [v]).map(x => optName(cf, x)).join(", ");
  if (Array.isArray(v)) return v.map(x => (x && (x.name || x.id)) || x).join(", ");
  return nfc(v) || null;
}
function cfNum(cf) {
  let v = cf.value;
  if (v === null || v === undefined || v === "") return null;
  if (cf.type === "drop_down") v = optName(cf, v);
  const n = parseFloat(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

// task ClickUp -> object gọn (bỏ phần lớn dữ liệu thừa ngay khi nhận)
function compact(t) {
  let tp = null, pid = null;
  for (const cf of t.custom_fields || []) {
    const k = kindOf(cf);
    if (k === "tp") tp = cfNum(cf); else if (k === "pid") pid = cfText(cf);
  }
  return {
    id: t.id, n: nfc(t.name), p: t.parent || null, s: nfc((t.status && t.status.status) || ""),
    t: (t.status && t.status.type) || "", a: (t.assignees || []).map(a => nfc(a.username || a.email || String(a.id))),
    tp, pid, u: t.url || "",
  };
}

// ---------------- tải một tháng: các trang chạy song song theo từng đợt ----------------
async function fetchMonth(m, estPages, onPage) {
  const out = []; let next = 0, done = false, wave = Math.max(2, Math.min(10, estPages || 3));
  while (!done) {
    const pages = Array.from({ length: wave }, (_, i) => next + i);
    next += wave;
    const res = await Promise.all(pages.map(p => api(`/list/${m.listId}/task`,
      { include_closed: true, subtasks: true, archived: false, page: p }).then(d => { onPage(); return d; })));
    for (const d of res) {
      const tasks = d.tasks || [];
      for (const t of tasks) out.push(compact(t));
      if (d.last_page || tasks.length < 100) { done = true; break; }
    }
    wave = 4;
  }
  // bỏ trùng phòng khi dữ liệu dịch trang trong lúc tải
  const seen = new Set();
  return out.filter(t => !seen.has(t.id) && seen.add(t.id));
}

// ---------------- dựng cây: version, Project ID kế thừa, task có/không điểm ----------------
const DONE = new Set(["done", "closed"]);
const EXCL = new Set(["canceled", "cancelled", "rejected"]);
function buildRows(m, tasks) {
  const byId = new Map(tasks.map(t => [t.id, t]));
  const kids = new Map();
  for (const t of tasks) if (t.p && byId.has(t.p)) { if (!kids.has(t.p)) kids.set(t.p, []); kids.get(t.p).push(t.id); }
  const memo = new Map();
  const hasTpDesc = id => {
    if (memo.has(id)) return memo.get(id);
    memo.set(id, false);
    let r = false;
    for (const k of kids.get(id) || []) { if (byId.get(k).tp !== null || hasTpDesc(k)) { r = true; break; } }
    memo.set(id, r); return r;
  };
  const rows = [], warnings = [];
  for (const t of tasks) {
    const anc = []; let cur = t, guard = 0;
    while (cur.p && byId.has(cur.p) && guard++ < 50) { cur = byId.get(cur.p); anc.push(cur); }
    const root = anc.length ? anc[anc.length - 1] : t;
    let pid = t.pid; for (let i = 0; !pid && i < anc.length; i++) pid = anc[i].pid;
    const desc = hasTpDesc(t.id);
    if (t.tp !== null && desc) warnings.push({ m: m.label, v: root.n, task: t.n, url: t.u });
    if (t.tp === null && (!anc.length || desc)) continue;
    rows.push({
      id: t.id, m: m.label, pid: pid || "(Chưa gán Project ID)", v: root.n, task: t.n, par: anc.length ? anc[0].n : "",
      st: t.s, done: DONE.has(t.t), ex: EXCL.has(t.s.toLowerCase()), tp: t.tp,
      ppl: t.a.length ? t.a : ["(Chưa giao)"], url: t.u,
    });
  }
  return { rows, warnings, taskCount: tasks.length };
}

// ---------------- nhận lệnh từ giao diện ----------------
onmessage = async ev => {
  const msg = ev.data;
  try {
    if (msg.type === "init") {
      S.base = msg.base || S.base; S.token = msg.token || ""; S.cfg = msg.cfg; S.conc = Math.max(1, Math.min(12, msg.cfg.concurrency || 6));
      fieldKind.clear(); optMaps.clear();
      return postMessage({ type: "ready", id: msg.id });
    }
    if (msg.type === "discover") {
      const res = await discover();
      return postMessage({ type: "discovered", id: msg.id, ...res });
    }
    if (msg.type === "load") {
      const t0 = performance.now();
      let pagesDone = 0;
      const total = msg.months.reduce((a, m) => a + Math.max(2, m.estPages || 3), 0);
      await Promise.all(msg.months.map(async m => {
        const tm = performance.now();
        const tasks = await fetchMonth(m, m.estPages, () => postMessage({ type: "progress", id: msg.id, done: ++pagesDone, total: Math.max(total, pagesDone + 1) }));
        const res = buildRows(m, tasks);
        postMessage({ type: "month", id: msg.id, key: m.key, listId: m.listId, ...res, ms: Math.round(performance.now() - tm) });
      }));
      return postMessage({ type: "loaded", id: msg.id, ms: Math.round(performance.now() - t0) });
    }
  } catch (e) {
    postMessage({ type: "error", id: msg.id, message: e.message || String(e), code: e.code || null });
  }
};
