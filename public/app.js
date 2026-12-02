// app.js — giao diện Sản lượng Task Point (không cần server; gọi ClickUp qua Web Worker)
"use strict";
(() => {
  const CFG = Object.assign({
    space: "Funlabs Team", minMonth: "2026-09", pointsField: "Task Point", projectField: "Funlabs_Project ID",
    autoRefreshMinutes: 10, concurrency: 6,
  }, window.SAN_LUONG_CONFIG || {});
  const ALL = "__all__";
  const CACHE_VER = 1;
  const $ = id => document.getElementById(id);
  const nf = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 });
  const fmt = x => nf.format(Math.round((x || 0) * 100) / 100);
  const fold = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
  const cmpVi = (a, b) => a.localeCompare(b, "vi");
  const sum = (arr, f) => arr.reduce((a, x) => a + f(x), 0);

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") e.className = v; else if (k === "style") e.style.cssText = v;
      else if (k === "text") e.textContent = v; else if (k.startsWith("on")) e[k] = v; else e.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat(3)) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return e;
  }

  // ---------------- lưu trữ ----------------
  const LS = {
    get(k, d) { try { const v = localStorage.getItem("sl_" + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem("sl_" + k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem("sl_" + k); } catch (e) {} },
  };
  const DB = (() => {
    let p;
    const open = () => p || (p = new Promise((res, rej) => {
      const r = indexedDB.open("san-luong-task-point", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    }));
    const tx = (mode, fn) => open().then(db => new Promise((res, rej) => {
      const t = db.transaction("kv", mode); const req = fn(t.objectStore("kv"));
      t.oncomplete = () => res(req && req.result); t.onerror = () => rej(t.error);
    }));
    return {
      get: k => tx("readonly", s => s.get(k)).catch(() => null),
      set: (k, v) => tx("readwrite", s => s.put(v, k)).catch(() => {}),
      clear: () => tx("readwrite", s => s.clear()).catch(() => {}),
    };
  })();
  const K = { meta: `v${CACHE_VER}|${CFG.space}|${CFG.minMonth}|meta`, month: id => `v${CACHE_VER}|month|${id}` };

  // ---------------- trạng thái ----------------
  const st = {
    token: LS.get("token", "") || sessionStorage.getItem("sl_token") || "",
    mode: "direct", base: "https://api.clickup.com/api/v2",
    meta: null, data: new Map(), deselected: new Set(LS.get("deselected", [])), newMonths: new Set(),
    colorBy: LS.get("colorBy", "month"), heatBy: "month", taskTab: "pt", taskLimit: 300,
    sortPeople: { k: "tot", dir: -1 }, busy: false, lastSync: LS.get("lastSync", 0), soloPrev: null,
    L: [], lastErr: null,
  };

  // ---------------- worker ----------------
  let worker, reqId = 0;
  const pending = new Map();
  function startWorker() {
    worker = new Worker("data-worker.js");
    worker.onmessage = e => {
      const m = e.data;
      if (m.type === "status") return setSync("busy", m.text);
      if (m.type === "progress") return setProgress(m.done / m.total);
      if (m.type === "month") return onMonth(m);
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.type === "error") p.reject(Object.assign(new Error(m.message), { code: m.code })); else p.resolve(m);
    };
    worker.onerror = e => { setSync("err", "Lỗi xử lý dữ liệu: " + (e.message || e)); };
  }
  const call = (type, payload) => new Promise((resolve, reject) => {
    const id = ++reqId; pending.set(id, { resolve, reject }); worker.postMessage({ type, id, ...payload });
  });

  // ---------------- đồng bộ ----------------
  function setSync(kind, text) {
    $("syncDot").className = "dot " + (kind || "");
    $("syncText").textContent = text;
    $("syncText").title = text;
  }
  function setProgress(f) {
    $("progress").hidden = f === null;
    if (f !== null) $("progressBar").style.width = Math.max(3, Math.min(100, f * 100)).toFixed(1) + "%";
  }
  const ago = t => {
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return "vừa xong"; if (s < 3600) return Math.floor(s / 60) + " phút trước";
    if (s < 86400) return Math.floor(s / 3600) + " giờ trước"; return new Date(t).toLocaleString("vi-VN");
  };
  function idleSyncText() {
    if (st.busy || st.lastErr) return;
    if (st.lastSync) setSync("ok", "Cập nhật " + ago(st.lastSync) + (CFG.autoRefreshMinutes ? ` · tự làm mới mỗi ${CFG.autoRefreshMinutes} phút` : ""));
  }
  const canFetch = () => st.mode === "proxy" || !!st.token;

  async function detectMode() {
    const qp = new URLSearchParams(location.search).get("api");
    if (qp && qp.startsWith("/") && !qp.startsWith("//")) { st.base = location.origin + qp; return; } // chỉ cho phép cùng domain (để thử)
    try {
      const r = await fetch("api/clickup/__config", { cache: "no-store" });
      if (r.ok && (r.headers.get("content-type") || "").includes("json")) {
        const j = await r.json();
        if (j && j.proxy) { st.mode = "proxy"; st.base = new URL("api/clickup", location.href).href.replace(/\/$/, ""); }
      }
    } catch (e) { /* site tĩnh: gọi thẳng ClickUp */ }
  }

  async function ensureInit() {
    await call("init", { base: st.base, token: st.mode === "proxy" ? "" : st.token, cfg: CFG });
  }

  async function refresh() {
    if (st.busy || !canFetch()) return;
    st.busy = true; st.lastErr = null;
    setSync("busy", "Đang kết nối ClickUp..."); setProgress(0.02);
    try {
      await ensureInit();
      const d = await call("discover", {});
      const prev = new Set(((st.meta && st.meta.months) || []).map(m => m.key));
      if (prev.size) for (const m of d.months) if (!prev.has(m.key)) st.newMonths.add(m.key);
      st.meta = { space: d.space, team: d.team, months: d.months, at: Date.now() };
      DB.set(K.meta, st.meta);
      for (const k of [...st.data.keys()]) if (!d.months.some(m => m.key === k)) st.data.delete(k);
      if (!d.months.length) { setSync("err", `Không thấy list tháng nào từ ${monthLabel(CFG.minMonth)} trong space ${d.space.name}.`); return; }
      renderChips();
      const sel = d.months.filter(m => !st.deselected.has(m.key));
      await loadMonths(sel.length ? sel : d.months.slice(-1));
    } catch (e) {
      st.lastErr = e.message; setSync("err", e.message);
      if (e.code === 401) openToken(e.message);
    } finally {
      st.busy = false; setProgress(null);
    }
  }

  async function loadMonths(months) {
    setSync("busy", `Đang tải ${months.length} tháng từ ClickUp...`);
    const res = await call("load", {
      months: months.map(m => {
        const old = st.data.get(m.key);
        return { key: m.key, label: m.label, listId: m.listId, estPages: old ? Math.ceil(old.taskCount / 100) + 1 : 3 };
      }),
    });
    st.lastSync = Date.now(); LS.set("lastSync", st.lastSync);
    setSync("ok", `Đã cập nhật ${months.length} tháng trong ${(res.ms / 1000).toFixed(1)} giây`);
    setTimeout(idleSyncText, 8000);
  }

  function onMonth(m) {
    const meta = st.meta && st.meta.months.find(x => x.key === m.key);
    const rec = { key: m.key, label: meta ? meta.label : monthLabel(m.key), listId: m.listId, rows: m.rows, warnings: m.warnings, taskCount: m.taskCount, fetchedAt: Date.now() };
    st.data.set(m.key, rec);
    DB.set(K.month(m.listId), rec);
    showDash(); rebuild();
  }

  async function loadCache() {
    const meta = await DB.get(K.meta);
    if (!meta) return;
    st.meta = meta;
    const recs = await Promise.all(meta.months.map(m => DB.get(K.month(m.listId))));
    recs.forEach(r => { if (r) st.data.set(r.key, r); });
    if (st.data.size) { renderChips(); showDash(); rebuild(); if (st.lastSync) idleSyncText(); else setSync("ok", "Dữ liệu đã lưu"); }
  }

  // ---------------- tháng ----------------
  const monthLabel = key => key.slice(5) + "/" + key.slice(0, 4);
  const monthIdx = key => (+key.slice(0, 4)) * 12 + (+key.slice(5)) - 1;
  const visibleMonths = () => ((st.meta && st.meta.months) || []).filter(m => !st.deselected.has(m.key) && st.data.has(m.key));
  // màu theo tháng: cố định theo lịch, 8 tháng liên tiếp luôn khác màu và không đổi khi có tháng mới
  function monthColor(key, shown) {
    if (shown && shown.length > 8 && shown.indexOf(key) < shown.length - 8) return "var(--other)";
    return `var(--s${(monthIdx(key) % 8) + 1})`;
  }

  function renderChips() {
    const box = $("monthChips");
    const months = (st.meta && st.meta.months) || [];
    box.replaceChildren(...months.map(m => {
      const on = !st.deselected.has(m.key);
      return el("button", {
        class: "chip" + (on ? " on" : "") + (st.newMonths.has(m.key) ? " new" : ""), title: m.name, "aria-pressed": on ? "true" : "false",
        onclick: () => toggleMonth(m),
      }, el("i", { style: `background:${monthColor(m.key)}` }), m.label);
    }));
  }
  function toggleMonth(m) {
    st.soloPrev = null;
    if (st.deselected.has(m.key)) st.deselected.delete(m.key);
    else {
      const onCount = st.meta.months.filter(x => !st.deselected.has(x.key)).length;
      if (onCount <= 1) return; // luôn giữ ít nhất 1 tháng
      st.deselected.add(m.key);
    }
    LS.set("deselected", [...st.deselected]);
    renderChips(); rebuild();
    if (!st.deselected.has(m.key) && !st.data.has(m.key) && canFetch() && !st.busy) {
      st.busy = true;
      ensureInit().then(() => loadMonths([m])).catch(e => setSync("err", e.message)).finally(() => { st.busy = false; setProgress(null); });
    }
  }
  function soloMonth(key) {
    const keys = st.meta.months.map(m => m.key);
    if (st.soloPrev) { st.deselected = new Set(st.soloPrev); st.soloPrev = null; }
    else { st.soloPrev = [...st.deselected]; st.deselected = new Set(keys.filter(k => k !== key)); }
    LS.set("deselected", [...st.deselected]); renderChips(); rebuild();
  }

  // ---------------- dữ liệu dạng dòng (task × người) ----------------
  function rebuild() {
    const L = [];
    for (const m of visibleMonths()) {
      for (const r of st.data.get(m.key).rows) {
        const n = r.ppl.length;
        for (const p of r.ppl) L.push({ ...r, person: p, n, mk: m.key });
      }
    }
    st.L = L;
    refreshOptions();
    scheduleRender();
  }
  function opts(sel, values, allLabel) {
    const cur = sel.value;
    sel.replaceChildren(el("option", { value: ALL }, allLabel), ...values.map(v => el("option", { value: v }, v)));
    sel.value = values.includes(cur) ? cur : ALL;
  }
  const uniq = a => [...new Set(a)].sort(cmpVi);
  function refreshOptions() {
    const keep = { p: $("fPerson").value || LS.get("fPerson", ALL), pid: $("fPid").value || ALL, v: $("fVer").value || ALL };
    opts($("fPerson"), uniq(st.L.map(l => l.person)), "Tất cả mọi người");
    if ([...$("fPerson").options].some(o => o.value === keep.p)) $("fPerson").value = keep.p;
    const p = $("fPerson").value;
    const base = st.L.filter(l => p === ALL || l.person === p);
    opts($("fPid"), uniq(base.map(l => l.pid)), "Tất cả Project ID");
    if ([...$("fPid").options].some(o => o.value === keep.pid)) $("fPid").value = keep.pid;
    const pid = $("fPid").value;
    opts($("fVer"), uniq(base.filter(l => pid === ALL || l.pid === pid).map(l => l.v)), "Tất cả version");
    if ([...$("fVer").options].some(o => o.value === keep.v)) $("fVer").value = keep.v;
  }
  function state() {
    return {
      p: $("fPerson").value, pid: $("fPid").value, v: $("fVer").value, q: fold($("fText").value.trim()),
      done: $("fDone").checked, split: $("fSplit").checked, ex: $("fEx").checked,
    };
  }
  const credit = (l, s) => s.split ? l.tp / l.n : l.tp;
  const counted = (l, s) => l.tp !== null && (s.ex || !l.ex) && (!s.done || l.done);
  const noPt = (l, s) => l.tp === null && (s.ex || !l.ex);
  function filt(s, skip = {}) {
    const out = [];
    for (const l of st.L) {
      if (!skip.p && s.p !== ALL && l.person !== s.p) continue;
      if (!skip.pid && s.pid !== ALL && l.pid !== s.pid) continue;
      if (!skip.v && s.v !== ALL && l.v !== s.v) continue;
      if (s.q) { if (l.fq === undefined) l.fq = fold(l.task + " " + l.par); if (!l.fq.includes(s.q)) continue; }
      out.push(l);
    }
    return out;
  }
  function setFilter(id, value) {
    const sel = $(id), next = sel.value === value ? ALL : value;
    sel.value = next;
    if (id === "fPid") $("fVer").value = ALL;
    if (id === "fPerson") LS.set("fPerson", next);
    refreshOptions(); sel.value = next; scheduleRender();
  }

  // ---------------- tooltip ----------------
  const tip = $("tip");
  function showTip(ev, nodes) {
    tip.replaceChildren(...nodes.filter(Boolean)); tip.style.display = "block";
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = ev.clientX + 14, y = ev.clientY + 14;
    if (x + w > innerWidth - 8) x = ev.clientX - w - 14;
    if (y + h > innerHeight - 8) y = ev.clientY - h - 14;
    tip.style.left = x + "px"; tip.style.top = y + "px";
  }
  const hideTip = () => { tip.style.display = "none"; };
  const tipRow = (color, name, value) => el("div", { class: "r" }, el("span", {}, color ? el("i", { class: "key", style: `background:${color}` }) : null, name), el("span", {}, value));
  function hover(node, fn) {
    node.onmousemove = ev => showTip(ev, fn());
    node.onmouseleave = hideTip;
    node.tabIndex = 0;
    node.onfocus = () => { const r = node.getBoundingClientRect(); showTip({ clientX: r.right, clientY: r.top }, fn()); };
    node.onblur = hideTip;
  }

  // ---------------- vẽ ----------------
  let raf = 0;
  function scheduleRender() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); }
  function showDash() {
    $("dash").hidden = false; $("filters").hidden = false; $("empty").hidden = true;
    if (st.meta) $("meta").textContent = `${st.meta.team ? st.meta.team.name + " · " : ""}Space ${st.meta.space.name} · từ tháng ${monthLabel(CFG.minMonth)}`;
  }

  function render() {
    if (!st.L.length && !st.data.size) return;
    const s = state();
    const months = visibleMonths();
    const mkeys = months.map(m => m.key);
    const rows = filt(s);
    renderTiles(s, rows, months);
    renderTrend(s, rows, months);
    renderHeat(s, months);
    renderPeople(s, months);
    renderPidVer(s);
    renderPeopleTable(s, months);
    renderTasks(s, rows, mkeys);
  }

  function renderTiles(s, rows, months) {
    const cnt = rows.filter(l => counted(l, s));
    const pts = sum(cnt, l => credit(l, s));
    const ptIds = new Set(cnt.map(l => l.id));
    const noIds = new Set(rows.filter(l => noPt(l, s)).map(l => l.id));
    const ppl = new Set(cnt.map(l => l.person));
    const cover = ptIds.size + noIds.size ? ptIds.size / (ptIds.size + noIds.size) : 0;
    let delta = null;
    if (months.length >= 2) {
      const a = months[months.length - 2].key, b = months[months.length - 1].key;
      const pa = sum(cnt.filter(l => l.mk === a), l => credit(l, s)), pb = sum(cnt.filter(l => l.mk === b), l => credit(l, s));
      const pc = pa ? Math.round((pb - pa) / pa * 100) : null;
      delta = el("div", { class: "d" }, `Tháng ${months[months.length - 1].label}: `, el("b", {}, fmt(pb)),
        pc === null ? "" : ` (${pc >= 0 ? "▲ +" : "▼ "}${pc}% so với tháng trước)`);
    }
    const tile = (v, k, d) => el("div", { class: "tile" }, el("div", { class: "v" }, v), el("div", { class: "k" }, k), d || null);
    $("tiles").replaceChildren(
      tile(fmt(pts), s.p === ALL ? "Tổng sản lượng (điểm, cộng theo người)" : "Sản lượng của " + s.p, delta),
      tile(nf.format(ptIds.size), "Task có điểm"),
      tile(nf.format(noIds.size), "Task chưa có điểm"),
      tile(Math.round(cover * 100) + "%", "Tỉ lệ task đã chấm điểm"),
      tile(nf.format(ppl.size), "Số người có điểm"),
    );
  }

  function renderTrend(s, rows, months) {
    const agg = months.map(m => ({ m, done: 0, open: 0, ids: new Set(), ppl: new Set() }));
    const at = new Map(agg.map(a => [a.m.key, a]));
    for (const l of rows) {
      if (!counted(l, s)) continue;
      const a = at.get(l.mk); if (!a) continue;
      const c = credit(l, s); if (l.done) a.done += c; else a.open += c;
      a.ids.add(l.id); a.ppl.add(l.person);
    }
    const max = Math.max(1e-9, ...agg.map(a => a.done + a.open));
    const solo = !!st.soloPrev;
    $("legTrend").replaceChildren(el("span", {}, el("i", { style: "background:var(--s1)" }), "Task Done"),
      s.done ? null : el("span", {}, el("i", { style: "background:var(--s1-soft)" }), "Chưa Done"));
    const H = 170;
    const box = $("cTrend"); box.replaceChildren();
    for (const a of agg) {
      const tot = a.done + a.open;
      const stack = el("div", { class: "stack" },
        el("div", { style: `height:${(a.done / max * H).toFixed(1)}px;background:var(--s1)` }),
        a.open > 0 ? el("div", { style: `height:${(a.open / max * H).toFixed(1)}px;background:var(--s1-soft)` }) : null);
      const col = el("div", { class: "col" + (solo && months.length === 1 ? " sel" : ""), role: "button", "aria-label": `Tháng ${a.m.label}: ${fmt(tot)} điểm`, onclick: () => soloMonth(a.m.key) },
        el("div", { class: "cap" }, fmt(tot)), stack);
      hover(col, () => [el("b", {}, fmt(tot) + " điểm"), el("div", { class: "k" }, "Tháng " + a.m.label),
        tipRow("var(--s1)", "Task Done", fmt(a.done)), s.done ? null : tipRow("var(--s1-soft)", "Chưa Done", fmt(a.open)),
        tipRow(null, "Task có điểm", a.ids.size), tipRow(null, "Số người", a.ppl.size),
        el("div", { class: "k" }, solo ? "Bấm để xem lại các tháng đã chọn" : "Bấm để chỉ xem tháng này")]);
      box.append(col);
    }
    const x = el("div", { class: "col-x" }, ...agg.map(a => el("span", { class: solo ? "sel" : "" }, a.m.label)));
    box.after(x); if (box._x) box._x.remove(); box._x = x;
  }

  function heatClass(v, max) {
    if (v <= 0) return "z";
    return "s" + Math.max(1, Math.min(7, Math.ceil(v / max * 7)));
  }
  function renderHeat(s, months) {
    const rows = filt(s, { p: true }).filter(l => counted(l, s));
    let cols;
    if (st.heatBy === "pid") {
      const tot = new Map(); for (const l of rows) tot.set(l.pid, (tot.get(l.pid) || 0) + credit(l, s));
      const ranked = [...tot.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]);
      const top = ranked.slice(0, 7), rest = new Set(ranked.slice(7));
      cols = top.map(p => ({ key: p, label: p.split(/[-–]/)[0].trim() || p, title: p, test: l => l.pid === p }));
      if (rest.size) cols.push({ key: "__other", label: "Khác", title: [...rest].join("\n"), test: l => rest.has(l.pid) });
    } else {
      cols = months.map(m => ({ key: m.key, label: m.label, title: "Tháng " + m.label, test: l => l.mk === m.key }));
    }
    const ppl = new Map();
    for (const l of rows) {
      if (!ppl.has(l.person)) ppl.set(l.person, { person: l.person, tot: 0, v: new Array(cols.length).fill(0) });
      const r = ppl.get(l.person); const c = credit(l, s); r.tot += c;
      const i = cols.findIndex(col => col.test(l)); if (i >= 0) r.v[i] += c;
    }
    const list = [...ppl.values()].sort((a, b) => b.tot - a.tot || cmpVi(a.person, b.person));
    const max = Math.max(1e-9, ...list.flatMap(r => r.v));
    const head = el("tr", {}, el("th", { class: "rh" }, "Người"),
      ...cols.map(c => el("th", { title: c.title, style: st.heatBy === "month" ? "cursor:pointer" : "", onclick: st.heatBy === "month" ? () => soloMonth(c.key) : null }, c.label)),
      el("th", {}, "Tổng"));
    const body = list.map(r => el("tr", { class: s.p === r.person ? "sel" : "" },
      el("td", { class: "rh", title: r.person, onclick: () => setFilter("fPerson", r.person) }, r.person),
      ...r.v.map((v, i) => {
        const td = el("td", { class: heatClass(v, max), onclick: () => setFilter("fPerson", r.person) }, v > 0 ? fmt(v) : "–");
        hover(td, () => [el("b", {}, fmt(v) + " điểm"), el("div", {}, r.person), el("div", { class: "k" }, cols[i].title)]);
        return td;
      }),
      el("td", { class: "tot" }, fmt(r.tot))));
    $("cHeat").replaceChildren(el("thead", {}, head), el("tbody", {}, ...body));
    $("heatRamp").replaceChildren("ít", ...[1, 2, 3, 4, 5, 6, 7].map(i => el("i", { class: "", style: `background:var(--h${i})` })), "nhiều",
      el("span", { style: "margin-left:8px" }, `ô đậm nhất ≈ ${fmt(max)} điểm`));
  }

  function categoriesFor(s, months) {
    if (st.colorBy === "status") return { cats: [{ key: "done", name: "Task Done", color: "var(--s1)" }, { key: "open", name: "Chưa Done", color: "var(--s1-soft)" }], of: l => l.done ? "done" : "open" };
    if (st.colorBy === "pid") {
      const tot = new Map(); for (const l of st.L) if (l.tp !== null) tot.set(l.pid, (tot.get(l.pid) || 0) + l.tp);
      const ranked = [...tot.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]);
      const top = ranked.slice(0, 7); const idx = new Map(top.map((p, i) => [p, i]));
      const cats = top.map((p, i) => ({ key: p, name: p, color: `var(--s${i + 1})` }));
      if (ranked.length > 7) cats.push({ key: "__other", name: "Project khác", color: "var(--other)" });
      return { cats, of: l => idx.has(l.pid) ? l.pid : "__other" };
    }
    const keys = months.map(m => m.key);
    const cats = months.map(m => ({ key: m.key, name: "Tháng " + m.label, color: monthColor(m.key, keys) }));
    if (keys.length > 8) {
      const old = new Set(keys.slice(0, keys.length - 8));
      return { cats: [{ key: "__old", name: "Các tháng trước", color: "var(--other)" }, ...cats.filter(c => !old.has(c.key))], of: l => old.has(l.mk) ? "__old" : l.mk };
    }
    return { cats, of: l => l.mk };
  }

  function hbar(box, items, opt = {}) {
    box.replaceChildren();
    if (!items.length) { box.append(el("div", { class: "more" }, "Không có dữ liệu với bộ lọc hiện tại.")); return; }
    const shown = items.slice(0, opt.limit || items.length);
    const max = Math.max(1e-9, ...shown.map(i => i.total));
    for (const it of shown) {
      const r = it.total / max;
      const track = el("div", { class: "track", style: `width:calc(${(r * 100).toFixed(2)}% - ${(r * 64).toFixed(1)}px)` });
      for (const sg of it.segs) {
        if (!(sg.v > 0)) continue;
        const b = el("div", { class: "seg-b", style: `flex:${sg.v} 1 0;background:${sg.color}` });
        hover(b, () => [el("b", {}, fmt(sg.v) + " điểm"), el("div", {}, sg.name ? el("i", { class: "key", style: `background:${sg.color}` }) : null, sg.name || it.label),
          sg.name ? el("div", { class: "k" }, it.label) : null, it.sub ? el("div", { class: "k" }, it.sub) : null]);
        track.append(b);
      }
      box.append(
        el("div", { class: "lbl" + (it.sel ? " sel" : ""), title: it.title || it.label, onclick: it.onClick }, it.label),
        el("div", { class: "row" + (opt.anySel && !it.sel ? " dim" : ""), onclick: it.onClick }, track, el("span", { class: "val" }, fmt(it.total))));
    }
    if (opt.limit && items.length > opt.limit) box.append(el("div", { class: "more" }, `và ${items.length - opt.limit} mục khác — lọc thêm để xem`));
  }

  function renderPeople(s, months) {
    const { cats, of } = categoriesFor(s, months);
    const ci = new Map(cats.map((c, i) => [c.key, i]));
    const P = new Map();
    for (const l of filt(s, { p: true })) {
      if (!counted(l, s)) continue;
      if (!P.has(l.person)) P.set(l.person, { person: l.person, tot: 0, v: new Array(cats.length).fill(0), n: 0 });
      const r = P.get(l.person); const c = credit(l, s); r.tot += c; r.n++;
      const i = ci.get(of(l)); if (i !== undefined) r.v[i] += c;
    }
    $("legPeople").replaceChildren(...cats.map(c => el("span", { title: c.name }, el("i", { style: `background:${c.color}` }), c.name.length > 40 ? c.name.slice(0, 38) + "…" : c.name)));
    for (const b of $("segColor").querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === st.colorBy);
    hbar($("cPeople"), [...P.values()].sort((a, b) => b.tot - a.tot || cmpVi(a.person, b.person)).map(r => ({
      label: r.person, total: r.tot, sel: s.p === r.person, sub: `${r.n} task có điểm`,
      segs: cats.map((c, i) => ({ v: r.v[i], color: c.color, name: c.name })), onClick: () => setFilter("fPerson", r.person),
    })), { anySel: s.p !== ALL });
  }

  function renderPidVer(s) {
    // mỗi task tính một lần; khi lọc một người thì lấy phần điểm của người đó
    const group = (list, key) => {
      const g = new Map();
      for (const l of list) {
        if (!counted(l, s)) continue;
        const k = key(l); if (!g.has(k)) g.set(k, { tp: new Map(), m: l.m });
        g.get(k).tp.set(l.id, s.p === ALL ? l.tp : credit(l, s));
      }
      return [...g.entries()].map(([k, d]) => ({ k, m: d.m, n: d.tp.size, tot: sum([...d.tp.values()], x => x) })).sort((a, b) => b.tot - a.tot);
    };
    hbar($("cPid"), group(filt(s, { pid: true, v: true }), l => l.pid).map(g => ({
      label: g.k, total: g.tot, sel: s.pid === g.k, sub: `${g.n} task có điểm`, segs: [{ v: g.tot, color: "var(--s1)" }], onClick: () => setFilter("fPid", g.k),
    })), { limit: 10, anySel: s.pid !== ALL });
    hbar($("cVer"), group(filt(s, { v: true }), l => l.v).map(g => ({
      label: g.k, total: g.tot, sel: s.v === g.k, sub: `Tháng ${g.m} · ${g.n} task có điểm`, segs: [{ v: g.tot, color: "var(--s1)" }], onClick: () => setFilter("fVer", g.k),
    })), { limit: 12, anySel: s.v !== ALL });
    $("verNote").textContent = (s.pid === ALL ? "" : "trong " + s.pid + " · ") + "bấm để lọc";
  }

  function renderPeopleTable(s, months) {
    const showM = months.length > 1 && months.length <= 8;
    const P = new Map();
    for (const l of filt(s, { p: true })) {
      if (!P.has(l.person)) P.set(l.person, { person: l.person, tot: 0, done: 0, n: 0, no: 0, by: {} });
      const r = P.get(l.person);
      if (counted(l, s)) { const c = credit(l, s); r.tot += c; r.n++; r.by[l.mk] = (r.by[l.mk] || 0) + c; if (l.done) r.done += c; }
      else if (noPt(l, s)) r.no++;
    }
    const list = [...P.values()].filter(r => r.n || r.no);
    const k = st.sortPeople.k, dir = st.sortPeople.dir;
    const val = r => k.startsWith("m:") ? (r.by[k.slice(2)] || 0) : k === "cov" ? (r.n + r.no ? r.n / (r.n + r.no) : 0) : r[k];
    list.sort((a, b) => (k === "person" ? dir * cmpVi(a.person, b.person) : dir * (val(a) - val(b))) || cmpVi(a.person, b.person));
    const th = (key, label, num) => el("th", {
      class: num ? "n" : "", onclick: () => { st.sortPeople = { k: key, dir: st.sortPeople.k === key ? -st.sortPeople.dir : (key === "person" ? 1 : -1) }; scheduleRender(); },
    }, label + (k === key ? (dir > 0 ? " ▲" : " ▼") : ""));
    const head = el("tr", {}, th("person", "Người"), showM ? months.map(m => th("m:" + m.key, m.label, 1)) : null,
      th("tot", "Sản lượng", 1), th("done", "Điểm task Done", 1), th("n", "Task có điểm", 1), th("no", "Task chưa điểm", 1), th("cov", "Đã chấm điểm", 1));
    const T = { tot: 0, done: 0, n: 0, no: 0, by: {} };
    const body = list.map(r => {
      T.tot += r.tot; T.done += r.done; T.n += r.n; T.no += r.no; for (const m of months) T.by[m.key] = (T.by[m.key] || 0) + (r.by[m.key] || 0);
      const cov = r.n + r.no ? r.n / (r.n + r.no) : 0;
      return el("tr", { class: "clk" + (s.p === r.person ? " sel" : ""), onclick: () => setFilter("fPerson", r.person) },
        el("td", {}, r.person), showM ? months.map(m => el("td", { class: "n" }, fmt(r.by[m.key] || 0))) : null,
        el("td", { class: "n" }, el("b", {}, fmt(r.tot))), el("td", { class: "n" }, fmt(r.done)), el("td", { class: "n" }, r.n), el("td", { class: "n" }, r.no),
        el("td", { class: "n" }, el("span", { class: "meter" }, el("span", {}, el("i", { style: `width:${Math.round(cov * 100)}%` })), Math.round(cov * 100) + "%")));
    });
    const foot = el("tr", {}, el("td", {}, "Tổng"), showM ? months.map(m => el("td", { class: "n" }, fmt(T.by[m.key] || 0))) : null,
      el("td", { class: "n" }, fmt(T.tot)), el("td", { class: "n" }, fmt(T.done)), el("td", { class: "n" }, T.n), el("td", { class: "n" }, T.no), el("td", {}));
    $("tPeople").replaceChildren(el("thead", {}, head), el("tbody", {}, ...body), el("tfoot", {}, foot));
  }

  function taskList(s, rows, mkeys) {
    const tab = st.taskTab;
    const list = tab === "pt" ? rows.filter(l => l.tp !== null && (s.ex || !l.ex)) : rows.filter(l => noPt(l, s));
    const mi = new Map(mkeys.map((k, i) => [k, i]));
    list.sort((a, b) => cmpVi(a.person, b.person) || mi.get(a.mk) - mi.get(b.mk) || cmpVi(a.v, b.v) || cmpVi(a.task, b.task));
    return list;
  }
  function warningsFor(s, mkeys) {
    const out = [];
    for (const k of mkeys) for (const w of st.data.get(k).warnings) if ((s.v === ALL || w.v === s.v)) out.push(w);
    return out;
  }
  function renderTasks(s, rows, mkeys) {
    const W = warningsFor(s, mkeys);
    $("tabWarn").hidden = !W.length; $("tabWarn").textContent = `Cảnh báo (${W.length})`;
    if (st.taskTab === "warn" && !W.length) st.taskTab = "pt";
    for (const b of $("segTask").querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === st.taskTab);
    $("tabPt").textContent = `Có điểm (${nf.format(rows.filter(l => l.tp !== null && (s.ex || !l.ex)).length)})`;
    $("tabNo").textContent = `Không có điểm (${nf.format(rows.filter(l => noPt(l, s)).length)})`;
    if (st.taskTab === "warn") {
      $("taskNote").textContent = "Task cha có điểm trong khi task con cũng có điểm — cả hai đều đang được cộng. Nên kiểm tra lại.";
      $("tTask").replaceChildren(el("thead", {}, el("tr", {}, el("th", {}, "Tháng"), el("th", {}, "Version"), el("th", {}, "Task cha có điểm"))),
        el("tbody", {}, ...W.map(w => el("tr", {}, el("td", {}, w.m), el("td", { class: "muted" }, w.v), el("td", {}, el("a", { href: w.url, target: "_blank", rel: "noopener" }, w.task))))));
      $("btnMore").hidden = true; return;
    }
    const list = taskList(s, rows, mkeys);
    $("taskNote").textContent = "Mỗi dòng là một task của một người. Bấm tên task để mở trong ClickUp.";
    const isPt = st.taskTab === "pt";
    const head = el("tr", {}, ...["Người", "Tháng", "Task", "Version", "Trạng thái"].map(h => el("th", {}, h)),
      isPt ? [el("th", { class: "n" }, "Task Point"), el("th", { class: "n" }, "Điểm tính")] : null);
    const body = list.slice(0, st.taskLimit).map(l => el("tr", {},
      el("td", {}, l.person), el("td", {}, l.m),
      el("td", {}, el("a", { href: l.url, target: "_blank", rel: "noopener" }, l.task), l.par ? el("div", { class: "subline" }, "↳ " + l.par) : null),
      el("td", { class: "muted" }, l.v),
      el("td", {}, el("span", { class: "pill" + (l.done ? " done" : "") + (l.ex ? " ex" : "") }, l.st)),
      isPt ? [el("td", { class: "n" }, fmt(l.tp)),
        el("td", { class: "n" }, counted(l, s) ? [fmt(credit(l, s)), l.n > 1 ? el("span", { class: "muted" }, ` (${l.n} người)`) : null] : el("span", { class: "muted" }, "không tính"))] : null));
    $("tTask").replaceChildren(el("thead", {}, head), el("tbody", {}, ...body));
    $("btnMore").hidden = list.length <= st.taskLimit;
    $("btnMore").textContent = `Xem thêm (${nf.format(list.length - st.taskLimit)} dòng nữa)`;
  }

  function exportCsv() {
    const s = state(); const months = visibleMonths(); const rows = filt(s);
    const list = taskList(s, rows, months.map(m => m.key));
    const q = v => { const t = v === null || v === undefined ? "" : String(v); return /[",\n;]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const head = ["Người", "Tháng", "Funlabs_Project ID", "Version", "Task cha", "Task", "Trạng thái", "Done", "Task Point", "Điểm tính", "Số người", "Link"];
    const lines = [head.join(",")].concat(list.map(l => [l.person, l.m, l.pid, l.v, l.par, l.task, l.st, l.done ? "x" : "", l.tp ?? "",
      counted(l, s) ? Math.round(credit(l, s) * 1000) / 1000 : "", l.n, l.url].map(q).join(",")));
    const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = el("a", { href: URL.createObjectURL(blob), download: `san_luong_${st.taskTab === "pt" ? "co_diem" : "khong_diem"}_${months.map(m => m.label.replace("/", "-")).join("_")}.csv` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ---------------- token ----------------
  function openToken(err) {
    $("token").value = st.token;
    $("tokenErr").textContent = err || "";
    $("remember").checked = !!LS.get("token", "") || !st.token;
    if (st.mode === "proxy") $("tokenErr").textContent = (err ? err + " " : "") + "Trang này đang dùng token chung đã cấu hình trên server — không cần nhập.";
    if (!$("dlgToken").open) $("dlgToken").showModal();
    setTimeout(() => $("token").focus(), 50);
  }
  function saveToken(e) {
    e.preventDefault();
    const v = $("token").value.trim();
    if (st.mode !== "proxy" && !/^pk_\w+/.test(v)) { $("tokenErr").textContent = "Token ClickUp cá nhân bắt đầu bằng pk_"; return; }
    st.token = v;
    if ($("remember").checked) { LS.set("token", v); sessionStorage.removeItem("sl_token"); }
    else { LS.del("token"); sessionStorage.setItem("sl_token", v); }
    $("dlgToken").close();
    refresh();
  }
  async function forget() {
    if (!confirm("Xoá token và toàn bộ dữ liệu đã lưu trên trình duyệt này?")) return;
    LS.del("token"); sessionStorage.removeItem("sl_token"); LS.del("lastSync"); LS.del("deselected");
    await DB.clear();
    st.token = ""; st.meta = null; st.data.clear(); st.L = []; st.lastSync = 0; st.deselected = new Set();
    $("dash").hidden = true; $("filters").hidden = true; $("empty").hidden = false;
    $("token").value = ""; setSync("", "Chưa kết nối"); $("dlgToken").close();
  }

  // ---------------- sự kiện ----------------
  function bind() {
    $("btnSettings").onclick = () => openToken();
    $("btnStart").onclick = () => openToken();
    $("btnCancel").onclick = () => $("dlgToken").close();
    $("formToken").onsubmit = saveToken;
    $("btnForget").onclick = forget;
    $("btnRefresh").onclick = () => canFetch() ? refresh() : openToken();
    $("fPerson").onchange = () => { LS.set("fPerson", $("fPerson").value); refreshOptions(); scheduleRender(); };
    $("fPid").onchange = () => { $("fVer").value = ALL; refreshOptions(); scheduleRender(); };
    $("fVer").onchange = scheduleRender;
    for (const id of ["fDone", "fSplit", "fEx"]) {
      $(id).checked = !!LS.get(id, false);
      $(id).onchange = () => { LS.set(id, $(id).checked); scheduleRender(); };
    }
    let t = 0; $("fText").oninput = () => { clearTimeout(t); t = setTimeout(scheduleRender, 140); };
    $("btnReset").onclick = () => {
      for (const id of ["fPerson", "fPid", "fVer"]) $(id).value = ALL; LS.set("fPerson", ALL); $("fText").value = "";
      if (st.soloPrev) soloMonth(null); refreshOptions(); scheduleRender();
    };
    $("btnCsv").onclick = exportCsv;
    $("btnMore").onclick = () => { st.taskLimit += 500; scheduleRender(); };
    $("segColor").onclick = e => { const v = e.target.dataset && e.target.dataset.v; if (v) { st.colorBy = v; LS.set("colorBy", v); scheduleRender(); } };
    $("segHeat").onclick = e => {
      const v = e.target.dataset && e.target.dataset.v; if (!v) return;
      st.heatBy = v; for (const b of $("segHeat").querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === v); scheduleRender();
    };
    $("segTask").onclick = e => { const v = e.target.dataset && e.target.dataset.v; if (v) { st.taskTab = v; st.taskLimit = 300; scheduleRender(); } };
    document.addEventListener("visibilitychange", autoTick);
    setInterval(() => { autoTick(); idleSyncText(); }, 30000);
    addEventListener("scroll", hideTip, { passive: true });
  }
  function autoTick() {
    if (document.hidden || st.busy || !canFetch() || !CFG.autoRefreshMinutes) return;
    if (Date.now() - st.lastSync > CFG.autoRefreshMinutes * 60000) refresh();
  }

  // ---------------- khởi động ----------------
  async function boot() {
    bind();
    startWorker();
    await Promise.all([loadCache(), detectMode()]);
    if (canFetch()) refresh();
    else if (!st.data.size) openToken();
  }
  boot();
})();
