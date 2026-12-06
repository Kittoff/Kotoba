// Onglet « Statistiques » : tuiles, graphiques en SVG (sans bibliothèque), tableau des données.
(() => {
  const C = { blue: "#338ced", orange: "#e76624", aqua: "#00a888", violet: "#9887ef" };
  const INK = { primary: "#e5e7eb", secondary: "#9ca3af", grid: "#263042", axis: "#3b4658", surface: "#111827" };
  const DAYMS = 86400000;
  const svgNS = "http://www.w3.org/2000/svg";

  const el = (tag, attrs = {}, parent) => {
    const n = document.createElementNS(svgNS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (parent) parent.appendChild(n);
    return n;
  };
  const fmtDay = (key) => { const [y, m, d] = key.split("-"); return `${+d}/${+m}`; };
  const fmtMin = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${String(Math.round((s % 3600) / 60)).padStart(2, "0")}` : `${Math.round(s / 60)} min`);

  function lastDays(n) {
    const out = [];
    const now = new Date();
    for (let i = n - 1; i >= 0; i--) out.push(kToday(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)));
    return out;
  }

  function niceMax(v) {
    if (v <= 0) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }

  // Infobulle partagée
  let tip;
  function showTip(evt, value, label) {
    if (!tip) { tip = document.createElement("div"); tip.className = "vtip"; document.body.appendChild(tip); }
    tip.replaceChildren();
    const v = document.createElement("b"); v.textContent = value;
    const l = document.createElement("span"); l.textContent = label;
    tip.append(v, l);
    tip.style.display = "block";
    const x = Math.min(evt.clientX + 14, innerWidth - tip.offsetWidth - 8);
    tip.style.left = x + "px";
    tip.style.top = evt.clientY - tip.offsetHeight - 10 + "px";
  }
  function hideTip() { if (tip) tip.style.display = "none"; }

  function axes(svg, W, H, pad, max, fmt) {
    for (let i = 0; i <= 3; i++) {
      const v = (max / 3) * i;
      const y = H - pad.b - ((H - pad.t - pad.b) * i) / 3;
      el("line", { x1: pad.l, x2: W - pad.r, y1: y, y2: y, stroke: i === 0 ? INK.axis : INK.grid, "stroke-width": 1 }, svg);
      const t = el("text", { x: pad.l - 6, y: y + 4, "text-anchor": "end", fill: INK.secondary, "font-size": 11 }, svg);
      t.textContent = fmt(v);
    }
  }

  function xLabels(svg, days, xOf, H, pad) {
    const step = days.length > 20 ? 7 : days.length > 10 ? 2 : 1;
    days.forEach((d, i) => {
      if ((days.length - 1 - i) % step) return;
      const t = el("text", { x: xOf(i), y: H - pad.b + 16, "text-anchor": "middle", fill: INK.secondary, "font-size": 11 }, svg);
      t.textContent = fmtDay(d);
    });
  }

  function barChart(box, days, values, color, fmtValue, fmtTip) {
    box.replaceChildren();
    const W = box.clientWidth || 760, H = 190, pad = { l: 44, r: 8, t: 10, b: 24 };
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", height: H, role: "img" });
    const max = niceMax(Math.max(...values, 0));
    axes(svg, W, H, pad, max, fmtValue);
    const slot = (W - pad.l - pad.r) / days.length;
    const bw = Math.max(3, Math.min(22, slot - 2));
    const xOf = (i) => pad.l + slot * i + slot / 2;
    const yOf = (v) => H - pad.b - ((H - pad.t - pad.b) * v) / max;
    values.forEach((v, i) => {
      const x = xOf(i) - bw / 2, y = yOf(v), h = H - pad.b - y;
      if (h > 0.5) {
        const r = Math.min(4, bw / 2, h);
        // barre arrondie en haut, posée à plat sur l'axe
        el("path", { d: `M${x},${H - pad.b} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${H - pad.b} Z`, fill: color, class: "bar" }, svg);
      }
      const hit = el("rect", { x: pad.l + slot * i, y: pad.t, width: slot, height: H - pad.t - pad.b, fill: "transparent", tabindex: 0 }, svg);
      const label = fmtTip(days[i], v, i);
      hit.addEventListener("pointermove", (e) => showTip(e, label[0], label[1]));
      hit.addEventListener("pointerleave", hideTip);
    });
    xLabels(svg, days, xOf, H, pad);
    box.appendChild(svg);
  }

  function lineChart(box, days, values, color, fmtTipFn) {
    box.replaceChildren();
    const W = box.clientWidth || 760, H = 190, pad = { l: 44, r: 12, t: 12, b: 24 };
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", height: H, role: "img" });
    // échelle à pas « ronds » (1, 2, 5, 10…) qui encadre les valeurs au plus près
    const lo = Math.min(...values), hi = Math.max(...values);
    let step = niceMax(Math.max(1, (hi - lo) / 3)), min, max;
    for (;;) {
      min = Math.floor(lo / step) * step;
      max = min + 3 * step;
      if (max >= hi) break;
      step = niceMax(step * 1.01);
    }
    for (let i = 0; i <= 3; i++) {
      const v = min + ((max - min) / 3) * i;
      const y = H - pad.b - ((H - pad.t - pad.b) * i) / 3;
      el("line", { x1: pad.l, x2: W - pad.r, y1: y, y2: y, stroke: i === 0 ? INK.axis : INK.grid }, svg);
      const t = el("text", { x: pad.l - 6, y: y + 4, "text-anchor": "end", fill: INK.secondary, "font-size": 11 }, svg);
      t.textContent = Math.round(v).toLocaleString("fr-FR");
    }
    const xOf = (i) => pad.l + ((W - pad.l - pad.r) * i) / Math.max(1, days.length - 1);
    const yOf = (v) => H - pad.b - ((H - pad.t - pad.b) * (v - min)) / (max - min);
    el("path", { d: values.map((v, i) => `${i ? "L" : "M"}${xOf(i)},${yOf(v)}`).join(" "), fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round" }, svg);
    const last = values.length - 1;
    el("circle", { cx: xOf(last), cy: yOf(values[last]), r: 4, fill: color, stroke: INK.surface, "stroke-width": 2 }, svg);
    xLabels(svg, days, xOf, H, pad);
    // réticule : suit le pointeur et s'accroche au jour le plus proche
    const cross = el("line", { y1: pad.t, y2: H - pad.b, stroke: INK.secondary, "stroke-width": 1, visibility: "hidden" }, svg);
    const dot = el("circle", { r: 4, fill: color, stroke: INK.surface, "stroke-width": 2, visibility: "hidden" }, svg);
    const hit = el("rect", { x: pad.l, y: pad.t, width: W - pad.l - pad.r, height: H - pad.t - pad.b, fill: "transparent" }, svg);
    hit.addEventListener("pointermove", (e) => {
      const r = svg.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(last, Math.round(((x - pad.l) / (W - pad.l - pad.r)) * last)));
      cross.setAttribute("x1", xOf(i)); cross.setAttribute("x2", xOf(i)); cross.setAttribute("visibility", "visible");
      dot.setAttribute("cx", xOf(i)); dot.setAttribute("cy", yOf(values[i])); dot.setAttribute("visibility", "visible");
      const t = fmtTipFn(days[i], values[i]);
      showTip(e, t[0], t[1]);
    });
    hit.addEventListener("pointerleave", () => { cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); hideTip(); });
    box.appendChild(svg);
  }

  function tile(value, label, sub) {
    const d = document.createElement("div");
    d.className = "tile";
    const b = document.createElement("b"); b.textContent = value;
    const s = document.createElement("span"); s.textContent = label;
    d.append(b, s);
    if (sub) { const m = document.createElement("small"); m.textContent = sub; d.append(m); }
    return d;
  }

  async function draw() {
    const d = await chrome.storage.local.get(["stats", "words", "cards"]);
    const stats = d.stats || {};
    const words = d.words || {};
    const cards = d.cards || [];
    const knownNow = Object.values(words).filter((x) => x === "known").length;
    const today = kToday();
    const days = lastDays(30);
    const S = (k) => stats[k] || {};

    // Série : jours consécutifs avec révisions ou au moins 1 min de visionnage
    const active = (k) => (S(k).reviews || 0) > 0 || (S(k).watch || 0) >= 60;
    // aujourd'hui compte s'il est actif, sans casser la série s'il ne l'est pas encore
    let streak = 0;
    const base0 = new Date();
    for (let i = 0; i < 3650; i++) {
      const k = kToday(new Date(base0.getFullYear(), base0.getMonth(), base0.getDate() - i));
      if (active(k)) streak++;
      else if (i > 0) break;
    }
    const totalWatch = Object.values(stats).reduce((a, s) => a + (s.watch || 0), 0);
    const totalReviews = Object.values(stats).reduce((a, s) => a + (s.reviews || 0), 0);
    const tReviews = S(today).reviews || 0, tAgain = S(today).again || 0;
    const now = Date.now();
    const mature = cards.filter((c) => c.interval >= 21).length;
    const fresh = cards.filter((c) => !c.reps && !c.lapses).length;
    const due = cards.filter((c) => c.due <= now).length;

    const tiles = document.getElementById("stTiles");
    tiles.replaceChildren(
      tile(`${streak} j`, "série en cours", "révisions ou visionnage chaque jour"),
      tile(knownNow.toLocaleString("fr-FR"), "mots connus"),
      tile(fmtMin(totalWatch), "d'immersion", `dont ${fmtMin(S(today).watch || 0)} aujourd'hui`),
      tile(String(tReviews), "révisions aujourd'hui", tReviews ? `${Math.round(((tReviews - tAgain) / tReviews) * 100)} % de réussite` : `${due} à faire`),
    );
    const cardsTiles = document.getElementById("stCards");
    cardsTiles.replaceChildren(
      tile(String(fresh), "cartes nouvelles"),
      tile(String(cards.length - fresh - mature), "en apprentissage", "intervalle < 21 jours"),
      tile(String(mature), "mûres", "intervalle ≥ 21 jours"),
      tile(totalReviews.toLocaleString("fr-FR"), "révisions au total"),
    );

    const empty = !Object.keys(stats).length;
    document.getElementById("stEmpty").style.display = empty ? "" : "none";

    // Mots connus au fil du temps (on reporte la dernière valeur connue sur les jours sans activité)
    let lastKnown = null;
    const firstKnown = days.map((k) => S(k).known).find((v) => v != null);
    const knownSeries = days.map((k) => {
      if (S(k).known != null) lastKnown = S(k).known;
      return lastKnown ?? firstKnown ?? knownNow;
    });
    knownSeries[knownSeries.length - 1] = knownNow;
    lineChart(document.getElementById("chKnown"), days, knownSeries, C.violet, (k, v) => [`${v.toLocaleString("fr-FR")} mots`, fmtDay(k)]);

    const rev = days.map((k) => S(k).reviews || 0);
    barChart(document.getElementById("chReviews"), days, rev, C.blue, (v) => Math.round(v), (k, v) => {
      const a = S(k).again || 0;
      return [`${v} révision${v > 1 ? "s" : ""}`, v ? `${fmtDay(k)} · ${Math.round(((v - a) / v) * 100)} % réussies` : fmtDay(k)];
    });

    const watch = days.map((k) => Math.round((S(k).watch || 0) / 60));
    barChart(document.getElementById("chWatch"), days, watch, C.aqua, (v) => Math.round(v) + " min", (k, v) => [`${v} min`, `${fmtDay(k)} · ${S(k).lookups || 0} mots recherchés`]);

    // Prévision : cartes à réviser les 14 prochains jours (aujourd'hui inclut le retard)
    const fdays = [], fvals = [];
    const base = new Date(); base.setHours(0, 0, 0, 0);
    for (let i = 0; i < 14; i++) {
      const start = base.getTime() + i * DAYMS, end = start + DAYMS;
      fdays.push(kToday(new Date(start)));
      fvals.push(cards.filter((c) => (i === 0 ? c.due < end : c.due >= start && c.due < end)).length);
    }
    barChart(document.getElementById("chForecast"), fdays, fvals, C.orange, (v) => Math.round(v), (k, v, i) => [`${v} carte${v > 1 ? "s" : ""}`, i === 0 ? "aujourd'hui (retard compris)" : fmtDay(k)]);

    // Tableau des données (30 derniers jours)
    const tb = document.getElementById("stTable");
    tb.replaceChildren();
    for (const k of [...days].reverse()) {
      const s = S(k);
      const tr = document.createElement("tr");
      for (const v of [fmtDay(k), s.reviews || 0, s.reviews ? Math.round(((s.reviews - (s.again || 0)) / s.reviews) * 100) + " %" : "–", s.newCards || 0, fmtMin(s.watch || 0), s.lookups || 0, s.known ?? "–"]) {
        const td = document.createElement("td"); td.textContent = v; tr.appendChild(td);
      }
      tb.appendChild(tr);
    }
  }

  window.kotobaDrawStats = draw;
  let t;
  addEventListener("resize", () => { clearTimeout(t); t = setTimeout(() => { if (document.getElementById("stats").classList.contains("on")) draw(); }, 200); });
})();
