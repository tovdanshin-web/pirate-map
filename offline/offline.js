/* Карта без интернета.
   Подложка: Protomaps (OpenStreetMap) + рельеф и горизонтали по открытым высотам, три файла PMTiles, порезанные на части в offline/tiles.
   Сохранённая карта лежит в IndexedDB кусками по 1 МБ. Есть интернет — спутник, нет — карта переключается сама и потом возвращается.
   Использует глобальные map, base, layersCtl, seaToast, serverSide из index.html. Сборка: tools/offline_map/README.md */
(() => {
  const DIR = "offline/tiles/", REC = 1048576, DB = "pm-offline", NAME = "Карта с тропами (без интернета)";
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const mb = b => Math.round(b / 1e6);
  let man = null, saved = false, busy = null, dbp = null;

  /* ---------- storage ---------- */
  const db = () => dbp ||= new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("rec"); r.result.createObjectStore("meta"); };
    r.onsuccess = () => ok(r.result); r.onerror = () => { dbp = null; no(r.error); };
  });
  const get = async (store, key) => { const d = await db(); return new Promise((ok, no) => { const q = d.transaction(store).objectStore(store).get(key); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); }); };
  const write = async (stores, fn) => { const d = await db(); return new Promise((ok, no) => { const t = d.transaction(stores, "readwrite"); fn(t); t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error || new Error("запись не удалась")); }); };

  /* ---------- reading: from the phone if saved, otherwise over the network ---------- */
  const lru = new Map();
  const record = (f, i) => {
    const k = f + "/" + i; let p = lru.get(k);
    if (p) { lru.delete(k); lru.set(k, p); return p; }
    p = get("rec", k).then(b => { if (!b) throw new Error("нет куска " + k); return b; });
    p.catch(() => lru.delete(k)); lru.set(k, p);
    if (lru.size > 24) lru.delete(lru.keys().next().value);
    return p;
  };
  const fromPhone = async (f, off, len) => {
    const a = Math.floor(off / REC), b = Math.floor((off + len - 1) / REC);
    const parts = await Promise.all(Array.from({ length: b - a + 1 }, (_, i) => record(f, a + i)));
    if (a === b) return parts[0].slice(off - a * REC, off - a * REC + len);
    const out = new Uint8Array(len); let pos = 0;
    parts.forEach((p, i) => { const s = i ? 0 : off - a * REC, u = new Uint8Array(p, s, Math.min(p.byteLength - s, len - pos)); out.set(u, pos); pos += u.length; });
    return out.buffer;
  };
  const partUrl = (f, i) => `${DIR}${f}-${String(i).padStart(2, "0")}.bin?v=${man.v}`;
  const fromNet = async (f, off, len, signal) => {
    const C = man.chunk, a = Math.floor(off / C), b = Math.floor((off + len - 1) / C), out = new Uint8Array(len); let pos = 0;
    for (let i = a; i <= b; i++) {
      const s = i === a ? off - a * C : 0, n = Math.min(C - s, len - pos);
      const r = await fetch(partUrl(f, i), { headers: { Range: `bytes=${s}-${s + n - 1}` }, signal }); if (!r.ok) throw new Error("HTTP " + r.status);
      let u = new Uint8Array(await r.arrayBuffer()); if (r.status === 200) u = u.subarray(s, s + n);
      out.set(u.subarray(0, n), pos); pos += n;
    }
    return out.buffer;
  };
  class Source {
    constructor(f) { this.f = f; }
    getKey() { return this.f; }
    async getBytes(off, len, signal) {
      const n = Math.max(0, Math.min(len, man.files[this.f].size - off));
      return { data: saved ? await fromPhone(this.f, off, n) : await fromNet(this.f, off, n, signal) };
    }
  }

  /* ---------- the map itself ---------- */
  const P = protomapsL, kind = (...k) => (z, f) => k.includes(f.props.kind), det = (...k) => (z, f) => k.includes(f.props.kind_detail);
  const line = (color, w, dash, cap) => new P.LineSymbolizer({ color, width: P.exp(1.5, w), ...(dash ? { dash } : {}), lineCap: cap || "round", lineJoin: "round" });
  const fill = (dataLayer, color, filter, minzoom) => ({ dataLayer, dataSource: "base", filter, minzoom, symbolizer: new P.PolygonSymbolizer({ fill: color }) });
  const road = (symbolizer, filter, minzoom) => ({ dataLayer: "roads", dataSource: "base", filter, minzoom, symbolizer });
  const major = kind("highway", "major_road"), minor = (z, f) => f.props.kind === "minor_road" && f.props.kind_detail !== "service", service = det("service");
  const track = det("track"), town = det("footway", "sidewalk", "crossing", "steps", "pedestrian", "corridor", "cycleway"),
    foot = (z, f) => f.props.kind === "path" && f.props.kind_detail !== "track" && !town(z, f);   // red = trails, thin grey = pavements in towns
  const paint = [
    fill("earth", "#eef0e4"),
    fill("landuse", "#c9dfb4", kind("wood", "forest")), fill("landuse", "#dbe6c0", kind("scrub", "grassland", "grass", "meadow", "park")),
    fill("landuse", "#ece6cf", kind("farmland", "orchard", "vineyard")), fill("landuse", "#e6e1da", kind("residential", "industrial", "commercial")),
    fill("landuse", "#dcd9d0", kind("bare_rock", "scree", "quarry")), fill("landuse", "#f3e7b8", kind("beach", "sand")), fill("landuse", "#cfe3da", kind("wetland")),
    { dataLayer: "contours", dataSource: "cont", minzoom: 13, filter: (z, f) => !f.props.big && z >= 14, symbolizer: new P.LineSymbolizer({ color: "rgba(160,104,52,.45)", width: .7 }) },
    { dataLayer: "contours", dataSource: "cont", minzoom: 12, filter: (z, f) => !!f.props.big, symbolizer: new P.LineSymbolizer({ color: "rgba(150,92,40,.75)", width: 1.1 }) },
    { dataLayer: "water", dataSource: "base", filter: (z, f) => f.geomType === 3, symbolizer: new P.PolygonSymbolizer({ fill: "#9cc9e3" }) },
    { dataLayer: "water", dataSource: "base", minzoom: 11, filter: (z, f) => f.geomType === 2, symbolizer: new P.LineSymbolizer({ color: "#5aa3cc", width: P.exp(1.4, [[11, .6], [16, 2.5]]) }) },
    { dataLayer: "earth", dataSource: "base", minzoom: 14, filter: kind("cliff"), symbolizer: new P.LineSymbolizer({ color: "#6f6a62", width: 1.8 }) },
    { dataLayer: "buildings", dataSource: "base", minzoom: 14, symbolizer: new P.PolygonSymbolizer({ fill: "#a89c90" }) },
    { dataLayer: "boundaries", dataSource: "base", filter: kind("country"), symbolizer: new P.LineSymbolizer({ color: "#a0459a", width: P.exp(1.3, [[6, 1.2], [15, 3]]), dash: [8, 4] }) },
    road(line("#7c756b", [[13, 1.6], [16, 6], [19, 16]]), service, 13), road(line("#fff", [[13, .8], [16, 4], [19, 13]]), service, 13),
    road(line("#7c756b", [[11, .9], [14, 3.4], [16, 9], [19, 26]]), minor, 11), road(line("#fff", [[11, .5], [14, 2.2], [16, 7], [19, 23]]), minor, 11),
    road(line("#a5672a", [[7, 1], [12, 3.6], [16, 13], [19, 34]]), major), road(line("#ffd28a", [[7, .6], [12, 2.4], [16, 10.5], [19, 30]]), major),
    road(line("#8b5a2b", [[12, 1], [15, 2.2], [18, 4]], [9, 5], "butt"), track, 12),
    road(line("rgba(120,112,104,.55)", [[14, .6], [16, 1.2], [19, 3]]), town, 15),
    road(line("rgba(255,255,255,.7)", [[13, 2.4], [15, 4], [18, 6]]), foot, 13), road(line("#c62828", [[12, .9], [15, 1.9], [18, 3.2]], [5, 4], "butt"), foot, 12),
    road(line("#555", [[9, .8], [16, 2.5]], [6, 4], "butt"), kind("rail"), 9),
  ];
  const nm = f => f.props["name:sr-Latn"] || f.props["name:latin"] || f.props.name || f.props["name:en"];
  const txt = { labelProps: ["name:sr-Latn", "name:latin", "name", "name:en"] }, halo = { stroke: "rgba(255,255,255,.92)", width: 2.5 };
  const label = (dataLayer, filter, minzoom, o, sort) => ({ dataLayer, dataSource: "base", filter, minzoom, sort, symbolizer: new P.CenteredTextSymbolizer({ ...txt, ...halo, ...o }) });
  const place = (...d) => (z, f) => f.props.kind === "locality" && d.includes(f.props.kind_detail);
  const peakText = new P.TextSymbolizer({ ...txt, ...halo, fill: "#5b3713", font: "600 11px sans-serif", lineHeight: 1.1 });
  const labels = [
    label("places", place("city", "town"), 6, { fill: "#1b1b1b", font: (z) => `700 ${z > 11 ? 16 : 13}px sans-serif` }),
    label("places", place("village"), 11, { fill: "#222", font: (z) => `600 ${z > 13 ? 13 : 11}px sans-serif` }),
    label("places", (z, f) => ["locality", "neighbourhood", "macrohood"].includes(f.props.kind) && !["city", "town", "village"].includes(f.props.kind_detail), 13, { fill: "#444", font: "500 11px sans-serif" }),
    { dataLayer: "pois", dataSource: "base", minzoom: 12, filter: (z, f) => f.props.kind === "peak" && !!nm(f), sort: (a, b) => (b.elevation || 0) - (a.elevation || 0),
      symbolizer: new P.CenteredTextSymbolizer({ ...halo, labelProps: (z, f) => { f.props.pmPeak ||= "▲ " + nm(f) + (f.props.elevation ? " " + Math.round(f.props.elevation) : ""); return ["pmPeak"]; }, fill: "#5b3713", font: "600 11px sans-serif", maxLineChars: 16 }) },
    label("pois", kind("spring", "drinking_water", "alpine_hut", "wilderness_hut", "shelter", "viewpoint", "cave_entrance", "place_of_worship", "attraction", "camp_site", "beach", "marina", "ferry_terminal", "fuel", "parking", "ruins", "archaeological_site", "fort", "castle", "memorial"), 15, { fill: "#2c5a63", font: "500 10.5px sans-serif", maxLineChars: 16 }),
    { dataLayer: "contours", dataSource: "cont", minzoom: 14, filter: (z, f) => !!f.props.big, symbolizer: new P.LineLabelSymbolizer({ labelProps: (z, f) => { f.props.t = String(f.props.ele); return ["t"]; }, fill: "#8a4f1d", stroke: "rgba(255,255,255,.85)", width: 2, font: "600 10px sans-serif", repeatDistance: 500 }) },
    { dataLayer: "roads", dataSource: "base", minzoom: 14, filter: (z, f) => !!nm(f) && f.props.kind !== "path", symbolizer: new P.LineLabelSymbolizer({ ...txt, fill: "#444", ...halo, font: "500 11px sans-serif" }) },
    label("water", (z, f) => f.geomType === 1 && !!nm(f), 9, { fill: "#1f5f86", font: "italic 500 12px sans-serif" }),
  ];
  const Hill = L.GridLayer.extend({
    createTile(c, done) {
      const img = document.createElement("img"); img.alt = "";
      this.options.pm.getZxy(c.z, c.x, c.y).then(t => {
        if (!t) return done(null, img);
        const u = URL.createObjectURL(new Blob([t.data], { type: "image/webp" }));
        img.onload = img.onerror = () => { URL.revokeObjectURL(u); done(null, img); }; img.src = u;
      }).catch(e => done(e, img));
      return img;
    }
  });
  const offMap = L.layerGroup();
  const build = () => {
    if (offMap.getLayers().length) return;
    const pm = f => new pmtiles.PMTiles(new Source(f)), B = [[41.75, 18.35], [43.6, 20.42]];
    offMap.addLayer(P.leafletLayer({ sources: { base: { url: pm("base"), maxDataZoom: 15 }, cont: { url: pm("cont"), maxDataZoom: 12 } }, paintRules: paint, labelRules: labels, backgroundColor: "#9cc9e3", maxZoom: 20, zIndex: 1, attribution: "© OpenStreetMap, Protomaps" }));
    const hill = new Hill({ pm: pm("hill"), maxNativeZoom: 12, minNativeZoom: 7, maxZoom: 20, bounds: B, zIndex: 2, attribution: "рельеф: AWS Terrain Tiles" });
    const soft = () => hill.setOpacity(map.getZoom() >= 16 ? .4 : map.getZoom() >= 14 ? .65 : 1);   // высоты с шагом 28 м: вблизи рельеф размыт, поэтому слабее
    offMap.addLayer(hill); soft(); map.on("zoomend", soft);
  };

  /* ---------- no internet → saved map, internet is back → satellite ---------- */
  let auto = null, fails = 0, good = 0, probing = false, stall = 0;   // auto = the base layer to return to
  const cur = () => Object.values(base).find(l => map.hasLayer(l));
  const swap = to => { const c = cur(); if (c === to) return; if (c) map.removeLayer(c); map.addLayer(to); };
  const probe = async ms => {
    if (navigator.onLine === false) return false;
    const a = new AbortController(), t = setTimeout(() => a.abort(), ms);
    try { await fetch("https://mt1.google.com/vt/lyrs=s&x=1&y=0&z=1&t=" + Date.now(), { mode: "no-cors", cache: "no-store", signal: a.signal }); return true; } catch { return false; } finally { clearTimeout(t); }
  };
  const goOff = () => { const c = cur(); if (auto || !saved || c === offMap) return; auto = c || base["Спутник Google"]; good = 0; swap(offMap); seaToast("Нет интернета: показываю сохранённую карту"); };
  const goOn = () => { if (!auto) return; const to = auto; auto = null; fails = 0; swap(to); };
  const check = async () => {
    if (probing || !saved) return; probing = true;
    try {
      if (auto) { good = await probe(3000) ? good + 1 : 0; if (good >= 2) goOn(); else if (good) setTimeout(check, 2500); }
      else if (cur() !== offMap && !await probe(5000)) goOff();
    } finally { probing = false; }
  };
  const watch = l => {
    if (!l.on || l === offMap) return;
    l.on("tileerror", () => { if (++fails >= 3) { fails = 0; check(); } });
    l.on("tileload", () => { fails = 0; clearTimeout(stall); stall = 0; });
    l.on("loading", () => { clearTimeout(stall); stall = setTimeout(check, 6000); });
    l.on("load", () => { clearTimeout(stall); stall = 0; });
  };
  // a layer picked by hand cancels the automatic return
  map.on("baselayerchange", e => { if (auto && e.layer !== offMap) auto = null; });
  addEventListener("offline", () => goOff()); addEventListener("online", () => check());
  setInterval(() => { if (auto && document.visibilityState === "visible") check(); }, 15000);
  // online-only labels lie over the saved map as empty or doubled text
  let lbl = false;
  map.on("layeradd", e => { if (e.layer === offMap && map.hasLayer(over["Подписи"])) { lbl = true; map.removeLayer(over["Подписи"]); } });
  map.on("layerremove", e => { if (e.layer === offMap && lbl) { lbl = false; map.addLayer(over["Подписи"]); } });

  /* ---------- saving ---------- */
  const parts = () => Object.entries(man.files).flatMap(([f, x]) => Array.from({ length: x.parts }, (_, i) => [f, i]));
  const donePct = done => { let b = 0; for (const [f, i] of parts()) if (done.has(f + i)) b += Math.min(man.chunk, man.files[f].size - i * man.chunk); return b; };
  async function save() {
    if (busy) return; const ctl = busy = new AbortController(); let lock = null;
    try {
      navigator.storage?.persist?.().catch(() => {});
      lock = await navigator.wakeLock?.request?.("screen").catch(() => null);
      let st = await get("meta", "state");
      if (!st || st.v !== man.v) { st = { v: man.v, done: [], ready: false }; saved = false; lru.clear(); await write(["rec", "meta"], t => { t.objectStore("rec").clear(); t.objectStore("meta").put(st, "state"); t.objectStore("meta").put(man, "man"); }); }
      const done = new Set(st.done), todo = parts().filter(([f, i]) => !done.has(f + i)); draw(donePct(done));
      const work = async () => {
        for (let p; !ctl.signal.aborted && (p = todo.shift());) {
          const [f, i] = p, want = Math.min(man.chunk, man.files[f].size - i * man.chunk);
          let buf = null;
          for (let k = 0; k < 4 && !buf; k++) {
            try { const r = await fetch(partUrl(f, i), { signal: ctl.signal, cache: "no-store" }); if (!r.ok) throw new Error("HTTP " + r.status); const b = await r.arrayBuffer(); if (b.byteLength !== want) throw new Error("кусок пришёл не целиком"); buf = b; }
            catch (e) { if (ctl.signal.aborted || k === 3) throw e; await new Promise(r => setTimeout(r, 1500 * (k + 1))); }
          }
          const s = [...done, f + i];
          await write(["rec", "meta"], t => {
            for (let o = 0, n = i * man.chunk / REC; o < want; o += REC, n++) t.objectStore("rec").put(buf.slice(o, o + REC), f + "/" + n);
            done.add(f + i); t.objectStore("meta").put({ v: man.v, done: [...done], ready: done.size === parts().length }, "state");
          });
          draw(donePct(done));
        }
      };
      await Promise.all([work(), work(), work()]);
      if (!ctl.signal.aborted) { saved = true; lru.clear(); seaToast("✓ Карта сохранена в телефон"); }
    } catch (e) {
      ctl.abort();
      err = /quota/i.test(e?.name + e?.message) ? "Не хватает места в памяти телефона." : "Загрузка прервалась. Нажми ещё раз, продолжу с того же места.";
    } finally { lock?.release?.().catch(() => {}); busy = null; draw(); }
  }
  let err = "";
  async function drop() { busy?.abort(); if (auto) goOn(); if (cur() === offMap) swap(base["Спутник Google"]); saved = false; lru.clear(); await write(["rec", "meta"], t => { t.objectStore("rec").clear(); t.objectStore("meta").clear(); }); draw(); }

  /* ---------- window ---------- */
  const css = document.createElement("style");
  css.textContent = `.offwin{position:fixed;inset:0;z-index:5000;display:grid;place-items:center;padding:16px;background:rgba(0,0,0,.5)}.offwin[hidden]{display:none}
.offbox{width:min(420px,100%);max-height:86vh;overflow:auto;background:#2c2c2e;color:#f2f2f7;border-radius:18px;padding:20px;display:grid;gap:12px;font-size:15px;line-height:1.45}
.offbox h3{margin:0;font-size:19px}.offbox p{margin:0}.offbox ol{margin:0;padding-left:20px;display:grid;gap:6px}.offbox .err{color:#ff9f8f}.offbox .ok{color:#7ee2b0}
.offbox button{min-height:46px;border-radius:12px;border:0;font:600 16px/1.2 inherit;font-family:inherit;padding:0 16px;background:rgba(255,255,255,.12);color:#fff;cursor:pointer}.offbox button.main{background:#e0a64a;color:#1c1c1e}.offbox button.quiet{background:none;color:#ff9f8f;font-weight:500}
.offbar{height:8px;border-radius:4px;background:rgba(255,255,255,.15);overflow:hidden}.offbar i{display:block;height:100%;width:0;background:#e0a64a}
.offtip{display:flex;align-items:center;gap:10px;width:100%;text-align:left;border:0;border-radius:12px;padding:11px 14px;margin:0 0 10px;background:rgba(224,166,74,.18);color:inherit;font:600 14px/1.35 inherit;font-family:inherit;cursor:pointer}.offtip[hidden]{display:none}`;
  document.head.append(css);
  const win = document.createElement("div"); win.className = "offwin"; win.hidden = true; win.innerHTML = `<div class="offbox" role="dialog" aria-label="Карта без интернета"></div>`; document.body.append(win);
  win.onclick = e => { if (e.target === win) win.hidden = true; };
  const tip = document.createElement("button"); tip.className = "offtip"; tip.hidden = true; tip.onclick = () => open(); document.querySelector(".searchrow")?.after(tip);
  function draw(bytes) {
    const box = win.firstChild, tot = man?.bytes || 0;
    tip.hidden = serverSide || saved || !man || !(standalone || ios); tip.textContent = busy ? `Сохраняю карту: ${Math.floor((bytes ?? 0) / tot * 100)}%` : standalone ? `Сохранить карту в телефон, чтобы работала без интернета (${mb(tot)} МБ)` : "Как поставить карту на экран «Домой», чтобы работала без интернета";
    if (busy && box.querySelector(".offbar")) { if (bytes != null) { box.querySelector(".offbar i").style.width = bytes / tot * 100 + "%"; box.querySelector(".offnum").textContent = `${mb(bytes)} из ${mb(tot)} МБ`; } return; }
    const about = "Точки, маршруты и карточки сохраняются сами. Подложка с дорогами, тропами и рельефом Черногории занимает " + mb(tot) + " МБ. Спутниковые снимки работают только с интернетом.";
    let h = "<h3>Карта без интернета</h3>";
    if (!man) h += "<p>Нет связи с сайтом, поэтому сохранить карту сейчас нельзя.</p>";
    else if (busy) h += `<p>Сохраняю. Не закрывай карту и не гаси экран.</p><div class="offbar"><i style="width:${(bytes ?? 0) / tot * 100}%"></i></div><p class="offnum">${mb(bytes ?? 0)} из ${mb(tot)} МБ</p><button data-a="stop">Остановить</button>`;
    else if (saved) h += `<p class="ok">✓ Карта сохранена в телефоне.</p><p>Когда интернета нет, она включается сама. Когда он появится, вернётся спутник.</p><button data-a="show">${cur() === offMap ? "Вернуть спутник" : "Посмотреть сохранённую карту"}</button><button class="quiet" data-a="drop">Удалить из телефона (освободит ${mb(tot)} МБ)</button>`;
    else if (ios && !standalone) h += `<p>Сначала поставь карту на экран «Домой»: у значка своя память, и сохранять нужно уже в нём.</p><ol><li>Открой эту страницу в Safari.</li><li>Нажми «Поделиться», потом «На экран «Домой»».</li><li>Открой карту со значка и введи пароль ещё раз.</li><li>Нажми жёлтую строку «Сохранить карту в телефон».</li></ol>`;
    else h += `<p>${about}</p>${err ? `<p class="err">${err}</p>` : ""}<button class="main" data-a="save">Сохранить, ${mb(tot)} МБ</button>`;
    box.innerHTML = h + `<button data-a="close">Закрыть</button>`;
    box.onclick = async e => {
      const a = e.target.dataset?.a; if (!a) return;
      if (a === "close") win.hidden = true;
      if (a === "save") { err = ""; save(); setTimeout(() => draw(0), 0); }
      if (a === "stop") busy?.abort();
      if (a === "show") { auto = null; swap(cur() === offMap ? base["Спутник Google"] : offMap); win.hidden = true; }
      if (a === "drop" && confirm("Удалить сохранённую карту из телефона? Точки и маршруты останутся.")) drop();
    };
  }
  function open() { draw(); win.hidden = false; }
  document.getElementById("offlineBtn")?.addEventListener("click", open);

  /* ---------- start ---------- */
  (async () => {
    let st = null; try { st = await get("meta", "state"); } catch {}
    try { man = await (await fetch(DIR + "manifest.json", { cache: "no-store" })).json(); } catch {}
    if (st?.ready) { saved = true; if (!man || man.v !== st.v) man = await get("meta", "man").catch(() => null) || man; }
    if (!man) return;
    build(); base[NAME] = offMap; layersCtl.addBaseLayer(offMap, NAME);
    Object.values(base).forEach(watch); draw(st?.v === man.v ? 0 : undefined);
    if (saved) navigator.onLine === false ? goOff() : check();
  })();

  /* ---------- the page itself (site version only): works offline, updates in the background ---------- */
  if ("serviceWorker" in navigator && !serverSide) {
    const had = !!navigator.serviceWorker.controller; let fresh = false, touched = false;
    addEventListener("pointerdown", () => touched = true, { capture: true, once: true });
    navigator.serviceWorker.register("sw.js").then(r => {
      const look = () => { if (document.visibilityState === "visible" && navigator.onLine !== false) r.update().catch(() => {}); };
      addEventListener("visibilitychange", look); setInterval(look, 60000);
    }).catch(() => {});
    // new version: applied at once if nobody has touched the map yet, otherwise a button; also when the map goes to the background
    navigator.serviceWorker.addEventListener("message", e => {
      if (e.data !== "pm-update") return; e.ports[0]?.postMessage("ok"); if (!had || fresh) return; fresh = true;
      if (!touched && !busy) return location.reload();
      const b = document.createElement("button"); b.id = "pmFresh"; b.textContent = "Карта обновилась. Показать новую";
      b.style.cssText = "position:fixed;left:50%;top:calc(12px + env(safe-area-inset-top));transform:translateX(-50%);z-index:6000;min-height:44px;padding:0 18px;border:0;border-radius:22px;background:var(--brass);color:#0b1620;font:700 15px var(--body);white-space:nowrap;box-shadow:0 4px 18px rgba(0,0,0,.5)";
      b.onclick = () => busy ? (b.textContent = "Дождись, пока карта сохранится") : location.reload(); document.body.append(b);
    });
    addEventListener("visibilitychange", () => { if (fresh && document.visibilityState === "hidden" && !busy) location.reload(); });
  }
  window.__off = { state: () => ({ saved, busy: !!busy, auto: !!auto, man }), goOff, goOn, save, drop, offMap };   // for checks
})();
