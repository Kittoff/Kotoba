// Kotoba : sous-titres japonais interactifs par-dessus n'importe quelle vidéo,
// liste des sous-titres, double sous-titres et lecture sur tout le web (Maj + survol).
(() => {
  // Une seule instance active : une nouvelle injection (mise à jour de l'extension) remplace l'ancienne
  const myToken = Math.random().toString(36).slice(2);
  window.__kotobaToken = myToken;
  const alive = () => {
    let ok = false;
    try { ok = window.__kotobaToken === myToken && !!chrome.runtime?.id; } catch {}
    return ok;
  };

  const JP = /[぀-ヿ㐀-䶿一-鿿]/;
  const DEFAULTS = {
    enabled: true, furigana: true, furiganaKnown: false, pauseOnHover: true,
    fontSize: 30, position: 8, offset: 0, colorNew: true,
    dual: false, dualBlur: false, frOnly: false, sidebar: false, webLookup: true, romaji: false, pitch: true,
  };
  // Mode d'affichage : japonais seul, japonais + français, ou français seulement
  const wantTr = () => settings.dual || settings.frOnly;
  const MODES = [
    { dual: false, frOnly: false, label: "JA", toast: "Sous-titres en japonais" },
    { dual: true, frOnly: false, label: "JA+FR", toast: "Japonais + traduction française" },
    { dual: false, frOnly: true, label: "FR", toast: "Sous-titres traduits en français" },
  ];
  const modeIndex = () => (settings.frOnly ? 2 : settings.dual ? 1 : 0);
  function cycleMode() {
    const m = MODES[(modeIndex() + 1) % 3];
    saveSettings({ dual: m.dual, frOnly: m.frOnly });
    updateDual();
    applyStyle();
    toast(m.toast);
  }
  let settings = { ...DEFAULTS };
  let words = {};
  let hidden = false;

  // Lecteurs connus : conteneur des sous-titres natifs
  const KNOWN = [
    { host: /youtube\.com$/, sel: ".ytp-caption-window-container" },
    { host: /netflix\.com$/, sel: ".player-timedtext" },
    { host: /primevideo\.com$|amazon\./, sel: ".atvwebplayersdk-captions-overlay" },
    { host: /disneyplus\.com$/, sel: ".dss-subtitle-renderer-wrapper, .hive-subtitle-renderer-wrapper" },
    { host: /max\.com$|hbomax\.com$/, sel: '[data-testid="CueBoxContainer"]' },
    { host: /hulu\.com$/, sel: ".ClosedCaption" },
    { host: /bilibili\.com$/, sel: ".bpx-player-subtitle-wrap, .bili-subtitle-x-subtitle-panel" },
    { host: /./, sel: ".vjs-text-track-display, .jw-captions, .plyr__captions, .shaka-text-container, .dplayer-subtitle, .art-subtitle" },
  ];
  const known = KNOWN.filter((k) => k.host.test(location.hostname));
  const isNetflix = /netflix\.com$/.test(location.hostname);

  // ---------- Stockage ----------
  const send = (msg) => new Promise((res) => {
    try { chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; res(r || {}); }); } catch { res({}); }
  });
  let onReady;
  const ready = new Promise((r) => { onReady = r; });
  chrome.storage.local.get(["settings", "words"], (d) => {
    settings = { ...DEFAULTS, ...(d.settings || {}) };
    words = d.words || {};
    applyStyle();
    onReady();
  });
  chrome.storage.onChanged.addListener((ch) => {
    if (!alive()) return;
    if (ch.settings) {
      const before = settings;
      settings = { ...DEFAULTS, ...(ch.settings.newValue || {}) };
      applyStyle();
      rerender();
      pageHooks?.rerender();
      if (before.dual !== settings.dual || before.frOnly !== settings.frOnly) updateDual();
      if (before.sidebar !== settings.sidebar) toggleSidebar(settings.sidebar);
      if (before.romaji !== settings.romaji && selOpen) showSelRomaji();
    }
    if (ch.words) { words = ch.words.newValue || {}; rerender(); pageHooks?.rerender(); }
  });
  const saveSettings = (patch) => {
    settings = { ...settings, ...patch };
    chrome.storage.local.get("settings", (d) => chrome.storage.local.set({ settings: { ...(d.settings || {}), ...patch } }));
  };
  const status = (lemma) => words[lemma] || "new";
  const isUnknown = (t) => t.kind === "word" && status(t.base) === "new";

  function freqLabel(rank) {
    if (!rank) return null;
    if (rank <= 1500) return { cls: "f1", text: `très courant · n° ${rank}` };
    if (rank <= 5000) return { cls: "f2", text: `courant · n° ${rank}` };
    if (rank <= 15000) return { cls: "f3", text: `moins courant · n° ${rank}` };
    return { cls: "f4", text: `rare · n° ${rank}` };
  }

  // ---------- Statistiques (temps de visionnage, recherches) ----------
  const stat = { watch: 0, lookups: 0 };
  function flushStats() {
    if (stat.watch < 1 && !stat.lookups) return;
    send({ type: "stat", watch: Math.round(stat.watch), lookups: stat.lookups });
    stat.watch = 0; stat.lookups = 0;
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) flushStats(); });

  // ---------- Interface (Shadow DOM, isolée du site) ----------
  let host, root, wrapEl, lineEl, rmEl, trEl, barEl, coachEl, popEl, infoEl, fileInput, sideEl, listEl, sideInfoEl, selEl;
  const CSS = `
    :host { all: initial; }
    .wrap { position: fixed; z-index: 2147483646; pointer-events: none; display: flex; flex-direction: column; align-items: center; font-family: "Hiragino Sans", "Noto Sans JP", "Yu Gothic", Meiryo, sans-serif; }
    .wrap.off { display: none; }
    .line { pointer-events: auto; text-align: center; color: #fff; line-height: 1.9; padding: .1em .5em; border-radius: 8px; background: rgba(0,0,0,.62); text-shadow: 0 1px 3px #000; max-width: 92%; }
    .line:empty, .trl:empty { display: none; }
    .rm { pointer-events: auto; margin-top: 3px; text-align: center; white-space: pre-line; color: #bae6fd; background: rgba(0,0,0,.55); border-radius: 6px; padding: .05em .6em; max-width: 90%; line-height: 1.35; font-family: system-ui, "Segoe UI", sans-serif; text-shadow: 0 1px 2px #000; }
    .rm:empty { display: none; }
    .trl { pointer-events: auto; margin-top: 4px; text-align: center; color: #e5e7eb; background: rgba(0,0,0,.55); border-radius: 6px; padding: .15em .6em; max-width: 88%; font-family: system-ui, sans-serif; line-height: 1.35; transition: filter .2s; }
    .trl.big { color: #fff; background: rgba(0,0,0,.62); text-shadow: 0 1px 3px #000; border-radius: 8px; padding: .2em .6em; max-width: 92%; margin-top: 0; }
    .trl.blur { filter: blur(6px); cursor: pointer; }
    .trl.blur:hover { filter: none; }
    .row { display: block; }
    .t { cursor: pointer; border-radius: 4px; padding: 0 1px; transition: background .1s; }
    .t:hover, .t.active { background: rgba(255,255,255,.22); }
    .t.new.word { border-bottom: 2px solid rgba(96,165,250,.95); }
    .t.learning.word { border-bottom: 2px solid #fbbf24; color: #fde68a; }
    .t.punct { cursor: default; }
    .nocolor .t.word { border-bottom: none !important; color: inherit !important; }
    rt { font-size: .45em; color: #e5e7eb; user-select: none; }
    .nofuri rt, .t.hidefuri rt { visibility: hidden; }
    .bar { pointer-events: auto; display: flex; flex-wrap: wrap; justify-content: center; gap: 4px; margin-top: 4px; opacity: 0; transition: opacity .2s; font-size: 12px; }
    .wrap:hover .bar { opacity: 1; }
    .bar button, .bar span { all: unset; background: rgba(17,24,39,.85); color: #e5e7eb; padding: 3px 8px; border-radius: 6px; cursor: pointer; font-family: system-ui, sans-serif; font-size: 12px; }
    .bar button:hover { background: #374151; }
    .bar button.on { background: #1d4ed8; color: #fff; }
    .bar span { cursor: default; }

    .side { position: fixed; z-index: 2147483646; top: 0; right: 0; bottom: 0; width: 360px; background: #0f172a; color: #e5e7eb; border-left: 1px solid #1f2937; box-shadow: -8px 0 30px rgba(0,0,0,.35); display: none; flex-direction: column; font-family: system-ui, "Noto Sans JP", sans-serif; pointer-events: auto; }
    .side.show { display: flex; }
    .side header { padding: 10px 12px; border-bottom: 1px solid #1f2937; }
    .side header .top { display: flex; align-items: center; gap: 8px; }
    .side header b { font-size: 14px; flex: 1; }
    .side select, .side header button { all: unset; background: #1e293b; color: #e5e7eb; border-radius: 6px; padding: 3px 8px; font-size: 12px; cursor: pointer; }
    .side .sinfo { font-size: 12px; color: #94a3b8; margin-top: 6px; line-height: 1.4; }
    .side .sinfo b { color: #e5e7eb; font-size: 12px; }
    .list { overflow-y: auto; flex: 1; padding: 4px 0 40px; scrollbar-width: thin; }
    .li { display: flex; gap: 8px; padding: 7px 12px; border-left: 3px solid transparent; cursor: pointer; font-family: "Hiragino Sans", "Noto Sans JP", "Yu Gothic", Meiryo, sans-serif; font-size: 17px; line-height: 1.75; }
    .li:hover { background: #111c33; }
    .li.cur { background: #172554; border-left-color: #60a5fa; }
    .li.i1 { border-left-color: #34d399; }
    .li.cur.i1 { border-left-color: #34d399; }
    .li.hide { display: none; }
    .li .tm { font: 11px system-ui, sans-serif; color: #64748b; min-width: 38px; padding-top: 6px; }
    .li .tx { flex: 1; }
    .li .bd { font: 10.5px system-ui, sans-serif; background: #064e3b; color: #a7f3d0; border-radius: 99px; padding: 1px 6px; margin-left: 6px; vertical-align: 2px; }
    .li rt { font-size: .5em; color: #94a3b8; }
    .empty { padding: 20px 14px; color: #94a3b8; font-size: 13px; line-height: 1.5; font-family: system-ui, sans-serif; }

    .pop { position: fixed; z-index: 2147483647; pointer-events: auto; width: 360px; max-height: 380px; overflow: auto; background: #111827; color: #f3f4f6; border: 1px solid #374151; border-radius: 12px; box-shadow: 0 12px 40px rgba(0,0,0,.5); padding: 12px 14px; font-family: system-ui, "Noto Sans JP", sans-serif; font-size: 14px; line-height: 1.45; display: none; }
    .pop.show { display: block; }
    .hw { font-size: 26px; font-family: "Hiragino Sans", "Noto Sans JP", "Yu Gothic", Meiryo, sans-serif; }
    .hw rt { font-size: .5em; color: #9ca3af; }
    .rd { color: #9ca3af; font-size: 13px; margin-left: 6px; }
    .tags { margin-top: 2px; }
    .tag { display: inline-block; font-size: 11px; padding: 1px 7px; border-radius: 999px; margin: 2px 4px 0 0; vertical-align: middle; font-family: system-ui, sans-serif; }
    .tag.c { background: #065f46; color: #a7f3d0; }
    .tag.f1 { background: #065f46; color: #a7f3d0; }
    .tag.f2 { background: #1e3a8a; color: #bfdbfe; }
    .tag.f3 { background: #3f3f46; color: #e4e4e7; }
    .tag.f4 { background: #4c1d95; color: #ddd6fe; }
    .tag.st-new { background: #1e3a8a; color: #bfdbfe; }
    .tag.st-learning { background: #78350f; color: #fde68a; }
    .tag.st-known { background: #14532d; color: #bbf7d0; }
    .tag.st-ignored { background: #374151; color: #d1d5db; }
    .conj { margin-top: 8px; font-size: 12.5px; background: #172033; border-radius: 8px; padding: 6px 8px; color: #cbd5e1; }
    .conj b { color: #e5e7eb; font-family: "Hiragino Sans", "Noto Sans JP", sans-serif; font-size: 14px; }
    .conj .st { display: inline-block; background: #1e293b; border-radius: 6px; padding: 1px 6px; margin: 3px 2px 0 0; }
    .conj .ar { color: #64748b; margin: 0 2px; }
    .ent { border-top: 1px solid #1f2937; margin-top: 8px; padding-top: 6px; }
    .ent:first-of-type { border-top: none; margin-top: 4px; }
    ol { margin: 4px 0 0; padding-left: 20px; }
    li { margin: 2px 0; }
    .pos { color: #93c5fd; font-size: 11.5px; font-style: italic; margin-right: 4px; }
    .alt { color: #9ca3af; font-size: 12px; }
    .acts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; position: sticky; bottom: -12px; background: #111827; padding: 6px 0; }
    .acts button { all: unset; cursor: pointer; padding: 5px 10px; border-radius: 7px; font-size: 12.5px; background: #1f2937; color: #e5e7eb; }
    .acts button:hover { background: #374151; }
    .acts button.primary { background: #2563eb; color: #fff; }
    .acts button.primary:hover { background: #1d4ed8; }
    .tr { margin-top: 8px; font-size: 13px; color: #d1d5db; background: #1f2937; padding: 6px 8px; border-radius: 7px; display: none; }
    .tr.show { display: block; }
    .ctx { margin-top: 8px; font-size: 13px; color: #9ca3af; font-family: "Hiragino Sans", "Noto Sans JP", sans-serif; }
    .ctx b { color: #fde68a; font-weight: 600; }
    .muted { color: #9ca3af; }
    .libban { position: fixed; z-index: 2147483644; pointer-events: auto; display: none; align-items: center; gap: 10px; flex-wrap: wrap; max-width: min(640px, calc(100vw - 24px)); box-sizing: border-box; background: rgba(15,23,42,.95); color: #f3f4f6; border: 1px solid #334155; border-radius: 12px; padding: 10px 14px; font: 14px/1.4 system-ui, sans-serif; box-shadow: 0 10px 30px rgba(0,0,0,.5); }
    .libban.show { display: flex; }
    .libban b.p { font-size: 20px; }
    .libban button { background: #1f2937; color: #f3f4f6; border: 1px solid #374151; border-radius: 8px; padding: 5px 10px; cursor: pointer; font-size: 13px; }
    .libban button.primary { background: #2563eb; border-color: #2563eb; }
    .coach { position: fixed; z-index: 2147483645; pointer-events: auto; display: none; width: 460px; max-width: calc(100vw - 16px); max-height: calc(100vh - 16px); overflow: auto; box-sizing: border-box; background: #0f172a; color: #f3f4f6; border: 1px solid #334155; border-radius: 14px; box-shadow: 0 16px 50px rgba(0,0,0,.55); padding: 12px 14px 14px; font-family: system-ui, "Noto Sans JP", sans-serif; font-size: 14px; line-height: 1.45; }
    .coach.show { display: block; }
    .coach header { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
    .coach header b { flex: 1; font-size: 15px; }
    .coach button { background: #1f2937; color: #f3f4f6; border: 1px solid #374151; border-radius: 8px; padding: 6px 10px; font-size: 13.5px; cursor: pointer; }
    .coach button:hover:not(:disabled) { background: #374151; }
    .coach button:disabled { opacity: .45; cursor: default; }
    .coach button.primary { background: #2563eb; border-color: #2563eb; }
    .coach button.rec { background: #dc2626; border-color: #dc2626; }
    .coach .ct { font-size: 22px; line-height: 2.1; font-family: "Hiragino Sans", "Noto Sans JP", "Yu Gothic", Meiryo, sans-serif; word-break: break-all; }
    .coach .crm { color: #bae6fd; font-size: 14px; margin-top: -4px; }
    .coach .ct .t.ok { color: #86efac; } .coach .ct .t.part { color: #fcd34d; } .coach .ct .t.miss { color: #fca5a5; text-decoration: underline wavy #f87171 1px; }
    .coach .cb { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0 4px; }
    .coach label { font-size: 12.5px; color: #9ca3af; display: flex; gap: 5px; align-items: center; cursor: pointer; }
    .coach .cm { height: 6px; background: #1f2937; border-radius: 3px; overflow: hidden; margin: 6px 0; visibility: hidden; }
    .coach .cm i { display: block; height: 100%; width: 0; background: #22c55e; transition: width .08s; }
    .coach .cm.on { visibility: visible; }
    .coach .cs { display: flex; align-items: baseline; gap: 10px; margin-top: 6px; }
    .coach .cs .sc { font-size: 30px; font-weight: 700; }
    .coach .heard { color: #cbd5e1; margin: 2px 0 6px; }
    .coach .mo { display: flex; flex-wrap: wrap; gap: 3px 8px; margin: 6px 0; }
    .coach .mo span.w { display: inline-flex; gap: 1px; }
    .coach .mo i { font-style: normal; font-size: 15px; padding: 1px 3px; border-radius: 4px; background: #14532d; }
    .coach .mo i.sub { background: #78350f; } .coach .mo i.del { background: #7f1d1d; text-decoration: line-through; }
    .coach svg { display: block; width: 100%; height: 120px; background: #111827; border-radius: 8px; margin-top: 8px; }
    .coach .lg { font-size: 12px; color: #9ca3af; display: flex; gap: 14px; margin-top: 4px; }
    .coach .lg b { display: inline-block; width: 14px; height: 3px; vertical-align: middle; margin-right: 4px; }
    .coach .msg { color: #fcd34d; margin: 6px 0; }
    .coach .hint { color: #94a3b8; font-size: 12px; margin-top: 8px; }
    .sel { position: fixed; z-index: 2147483646; pointer-events: auto; display: none; width: 420px; max-width: calc(100vw - 16px); max-height: 70vh; overflow: auto; box-sizing: border-box; background: #111827; color: #f3f4f6; border: 1px solid #374151; border-radius: 12px; box-shadow: 0 12px 40px rgba(0,0,0,.5); padding: 12px 14px; font-family: system-ui, "Noto Sans JP", sans-serif; font-size: 14px; line-height: 1.5; }
    .sel.show { display: block; }
    .sel .sx { font-size: 20px; line-height: 2; word-break: break-all; font-family: "Hiragino Sans", "Noto Sans JP", "Yu Gothic", Meiryo, sans-serif; }
    .sel .si { font-size: 12px; color: #9ca3af; margin-top: 2px; }
    .sel .acts button.on { background: #1d4ed8; color: #fff; }
    .sel .sr { font-size: 15px; color: #bae6fd; margin: 4px 0 2px; line-height: 1.4; white-space: pre-line; }
    .sel .sr:empty { display: none; }
    .pop .rom { color: #93c5fd; font-size: 13px; margin: -2px 0 4px; }
    .pa { margin: 4px 0 6px; } .pa svg { display: block; max-width: 100%; height: auto; } .pal { font-size: 12px; color: #cbd5e1; margin-top: 2px; }
    .coach svg.kpitch { width: auto; height: auto; background: none; margin: 0; border-radius: 0; }
    .coach .cacc { margin: 6px 0 2px; font-size: 13.5px; } .coach .cacc ul { margin: 4px 0 0; padding-left: 4px; list-style: none; } .coach .cacc li.ok { color: #86efac; } .coach .cacc li.bad { color: #fcd34d; } .coach .cacc .muted { color: #94a3b8; }
    .coach .cpa { display: flex; flex-wrap: wrap; gap: 6px 14px; margin: 4px 0 2px; } .coach .cpa > div { display: flex; flex-direction: column; align-items: flex-start; } .coach .cpa small { color: #94a3b8; font-size: 11px; }
    .sel .tr { font-size: 14.5px; color: #f3f4f6; }
    .hl { position: fixed; z-index: 2147483645; pointer-events: none; background: rgba(250, 204, 21, .38); border-radius: 3px; box-shadow: 0 0 0 1px rgba(234, 179, 8, .6); }
    .toast { position: fixed; z-index: 2147483647; left: 50%; top: 24px; transform: translateX(-50%); background: #111827; color: #f9fafb; padding: 8px 14px; border-radius: 8px; font: 13px system-ui, sans-serif; box-shadow: 0 6px 20px rgba(0,0,0,.4); }
  `;

  function ensureUI() {
    if (host) {
      if (!host.isConnected) document.documentElement.appendChild(host);
      return;
    }
    host = document.createElement("kotoba-overlay");
    root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>${CSS}</style>
      <div class="wrap off"><div class="line"></div><div class="rm"></div><div class="trl"></div>
        <div class="bar">
          <button data-a="replay" title="Revoir la phrase (Maj+R)">↺ Rejouer</button>
          <button data-a="coach" title="Coach de prononciation : répète la phrase (Maj+S)">🎤 Répéter</button>
          <button data-a="list" title="Liste des sous-titres (Maj+L)">☰ Liste</button>
          <button data-a="dual" title="Japonais / japonais + français / français seulement (Maj+T)">JA</button>
          <button data-a="furi" title="Furigana (Maj+F)">あ</button>
          <button data-a="romaji" title="Rōmaji sous le japonais (Maj+O)">Ro</button>
          <button data-a="file" title="Charger un fichier .srt / .vtt / .ass">📄 Fichier</button>
          <button data-a="copy" title="Copier la phrase">⧉</button>
          <button data-a="ytadd" title="Ajouter cette vidéo aux découvertes : Kotoba cherche des vidéos et chaînes proches" hidden>＋ Découvrir</button>
          <span class="info"></span>
        </div></div>
      <div class="side">
        <header><div class="top"><b>Sous-titres</b>
          <select class="flt" title="Filtrer"><option value="all">Toutes les phrases</option><option value="i1">i+1 : un seul mot nouveau</option><option value="new">Avec des mots nouveaux</option></select>
          <button data-a="close" title="Fermer (Maj+L)">✕</button></div>
          <div class="sinfo"></div></header>
        <div class="list"></div>
      </div>
      <div class="coach"></div>
      <div class="libban"></div>
      <div class="sel"></div>
      <div class="pop"></div>
      <input type="file" accept=".srt,.vtt,.ass,.ssa,.txt" hidden>`;
    wrapEl = root.querySelector(".wrap");
    lineEl = root.querySelector(".line");
    rmEl = root.querySelector(".rm");
    trEl = root.querySelector(".trl");
    barEl = root.querySelector(".bar");
    popEl = root.querySelector(".pop");
    selEl = root.querySelector(".sel");
    coachEl = root.querySelector(".coach");
    infoEl = root.querySelector(".info");
    fileInput = root.querySelector("input");
    sideEl = root.querySelector(".side");
    listEl = root.querySelector(".list");
    sideInfoEl = root.querySelector(".sinfo");
    barEl.addEventListener("click", (e) => {
      const a = e.target.closest("button")?.dataset.a;
      if (a === "replay") replay();
      if (a === "coach") toggleCoach();
      if (a === "ytadd") {
        toast("Recherche de vidéos proches…");
        send({ type: "ytAdd", url: location.href }).then((r) => toast(r.error ? r.error : r.duplicate ? "Déjà dans tes découvertes" : `Ajouté : ${r.videos} vidéos et ${r.channels} chaînes proches (onglet « À regarder »)`));
      }
      if (a === "list") saveSettings({ sidebar: !settings.sidebar }), toggleSidebar(settings.sidebar);
      if (a === "dual") cycleMode();
      if (a === "furi") saveSettings({ furigana: !settings.furigana }), applyStyle(), rerender();
      else if (a === "romaji") toggleRomaji();
      if (a === "file") fileInput.click();
      if (a === "copy") navigator.clipboard?.writeText(current.text || "").then(() => toast("Phrase copiée"));
    });
    fileInput.addEventListener("change", async () => {
      const f = fileInput.files[0];
      if (f) loadSubtitleFile(await f.text(), f.name);
      fileInput.value = "";
    });
    for (const el of [lineEl, listEl]) {
      el.addEventListener("mouseover", onWordOver);
      el.addEventListener("mouseleave", scheduleHide);
    }
    wrapEl.addEventListener("mouseenter", () => { inWrap = true; });
    wrapEl.addEventListener("mouseleave", (e) => {
      inWrap = false;
      // on quitte les sous-titres sans aller vers la fenêtre d'un mot : reprise de la lecture
      if (popEl && popEl.contains(e.relatedTarget)) return;
      setTimeout(() => { if (!inWrap && !popCtx) resumeIfPausedByUs(); }, 350);
    });
    lineEl.addEventListener("click", (e) => { const t = e.target.closest(".t[data-k]"); if (t) openFromEl(t); });
    listEl.addEventListener("click", onListClick);
    listEl.addEventListener("scroll", () => { userScrolledAt = Date.now(); }, { passive: true });
    root.querySelector(".side header").addEventListener("click", (e) => {
      if (e.target.closest("button")?.dataset.a === "close") { saveSettings({ sidebar: false }); toggleSidebar(false); }
    });
    root.querySelector(".flt").addEventListener("change", applyFilter);
    popEl.addEventListener("mouseenter", cancelHide);
    popEl.addEventListener("mouseleave", scheduleHide);
    popEl.addEventListener("click", onPopAction);
    selEl.addEventListener("mouseover", onWordOver);
    selEl.addEventListener("mouseleave", scheduleHide);
    selEl.addEventListener("click", onSelClick);
    coachEl.addEventListener("mouseover", onWordOver);
    coachEl.addEventListener("mouseleave", scheduleHide);
    coachEl.addEventListener("click", onCoachClick);
    document.documentElement.appendChild(host);
    applyStyle();
  }

  function applyStyle() {
    if (!lineEl) return;
    lineEl.style.fontSize = settings.fontSize + "px";
    trEl.style.fontSize = Math.round(settings.fontSize * (settings.frOnly ? 0.85 : 0.6)) + "px";
    trEl.classList.toggle("big", !!settings.frOnly);
    trEl.classList.toggle("blur", !!settings.dualBlur && !settings.frOnly);
    lineEl.style.display = settings.frOnly ? "none" : "";
    rmEl.style.fontSize = Math.max(11, Math.round(settings.fontSize * 0.55)) + "px";
    rmEl.style.display = settings.romaji && !settings.frOnly ? "" : "none";
    barEl.querySelector('[data-a="romaji"]').classList.toggle("on", !!settings.romaji);
    barEl.querySelector('[data-a="ytadd"]').style.display = /(^|\.)youtube\.com$/.test(location.hostname) && /^\/(watch|shorts\/)/.test(location.pathname) ? "" : "none";
    lineEl.classList.toggle("nofuri", !settings.furigana);
    lineEl.classList.toggle("nocolor", !settings.colorNew);
    const db = barEl.querySelector('[data-a="dual"]');
    db.textContent = MODES[modeIndex()].label;
    db.classList.toggle("on", modeIndex() > 0);
    barEl.querySelector('[data-a="list"]').classList.toggle("on", !!settings.sidebar);
    barEl.querySelector('[data-a="furi"]').classList.toggle("on", !!settings.furigana);
    // (page Podcasts : ouverte exprès, la fenêtre des mots y reste disponible même si Kotoba est coupé sur les vidéos)
    host.style.display = (settings.enabled && !hidden) || pageHooks ? "" : "none";
  }

  function toast(text) {
    if (!root) return;
    const t = document.createElement("div");
    t.className = "toast";
    t.textContent = text;
    root.appendChild(t);
    setTimeout(() => t.remove(), 1800);
  }

  // ---------- Vidéo principale et placement ----------
  let video = null;
  function findVideo() {
    let best = null, area = 0;
    for (const v of document.querySelectorAll("video")) {
      const r = v.getBoundingClientRect();
      const a = r.width * r.height;
      if (r.width > 200 && r.height > 100 && a > area) { best = v; area = a; }
    }
    return best;
  }

  function place() {
    if (!host) return;
    const fs = document.fullscreenElement;
    const parent = fs && fs.tagName !== "VIDEO" ? fs : document.documentElement;
    if (host.parentNode !== parent) parent.appendChild(host);
    wrapEl.classList.toggle("off", !video);
    if (!video) return;
    const r = video.getBoundingClientRect();
    // le panneau latéral ne doit pas recouvrir les sous-titres
    const right = settings.sidebar && sideEl.classList.contains("show") ? Math.min(r.right, innerWidth - 360) : r.right;
    wrapEl.style.left = r.left + "px";
    wrapEl.style.width = Math.max(200, right - r.left) + "px";
    wrapEl.style.bottom = Math.max(0, innerHeight - r.bottom + (r.height * settings.position) / 100) + "px";
  }

  // ---------- Sources de sous-titres ----------
  // 1. fichier importé  2. transcription  3. piste texte japonaise de la vidéo  4. sous-titres affichés par le site
  let fileCues = null, fileName = "";
  let track = null;
  let domEl = null, domSel = null;
  let sourceName = "";
  let liveOn = false, liveClear = null, liveUttStart = null;
  let heldSub = null; // transcription arrivée pendant qu'on lisait la phrase à la souris
  // Pointeur sur la phrase ou fenêtre d'un mot ouverte : la transcription ne doit pas remplacer le texte sous la souris
  const readingLine = () => !!current.lines && (inWrap || popCtx?.src === "main");
  function expireLive(ms) {
    clearTimeout(liveClear);
    liveClear = setTimeout(() => (readingLine() ? expireLive(1000) : setLine("", null, null, "Transcription automatique")), ms);
  }
  const current = { text: "", start: null, end: null, lines: null, tr: "" };

  function setLine(text, start, end, src, opts = {}) {
    text = (text || "").replace(/​/g, "").replace(/[ \t]+\n/g, "\n").trim();
    sourceName = src;
    // Sous-titres du site dans une autre langue : on laisse ceux du site visibles
    if (text && !JP.test(text)) {
      if (src.startsWith("Sous-titres du site")) hideNative(false);
      text = "";
    } else if (text && src.startsWith("Sous-titres du site")) hideNative(true);
    if (text === current.text) return;
    current.text = text;
    current.start = start ?? (video ? video.currentTime : null);
    current.end = end ?? null;
    current.lines = null;
    current.tr = "";
    scheduleTranslation();
    if (!text) { render(); return; }
    // Les sources sans liste complète alimentent l'historique du panneau
    if (!opts.interim && !opts.noHist && !fileCues && !(track && trackCues().length)) addHistory(text, current.start);
    const mine = text;
    send({ type: "analyze", text }).then((r) => {
      if (current.text !== mine || !r.lines) return;
      current.lines = r.lines;
      render();
    });
  }

  // ---------- Double sous-titres ----------
  // On attend que la phrase soit stable (YouTube affiche ses sous-titres mot par mot),
  // et on garde la traduction précédente affichée jusqu'à ce que la nouvelle arrive.
  let trTimer = null, trReq = 0, trClearTimer = null;
  function scheduleTranslation() {
    clearTimeout(trClearTimer);
    if (!wantTr() || !trEl) return;
    if (!current.text) {
      trClearTimer = setTimeout(() => { if (!current.text) trEl.textContent = ""; }, 900);
      return;
    }
    // au plus une demande toutes les 0,6 s, pour le texte affiché à ce moment-là
    if (trTimer) return;
    trTimer = setTimeout(() => {
      trTimer = null;
      if (current.text && wantTr()) requestTranslation(current.text);
    }, 600);
  }
  function requestTranslation(text) {
    const id = ++trReq;
    send({ type: "translate", text: text.replace(/\n/g, " ") }).then((r) => {
      if (id !== trReq || !trEl || !wantTr()) return;
      if (r.text) {
        if (current.text === text) current.tr = r.text;
        trEl.style.opacity = "";
        trEl.textContent = r.text;
      } else {
        trEl.style.opacity = ".75";
        trEl.textContent = "Traduction indisponible — " + String(r.error || "pas de réponse de l'extension").replace(/^Error: /, "");
      }
    });
  }
  function updateDual() {
    if (!trEl) return;
    if (!wantTr()) { clearTimeout(trTimer); trTimer = null; trEl.textContent = ""; return; }
    if (current.tr) trEl.textContent = current.tr;
    else if (current.text) requestTranslation(current.text);
  }

  function parseTime(t) {
    const m = t.trim().replace(",", ".").match(/(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)/);
    if (!m) return NaN;
    return (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3];
  }

  function parseSubtitles(txt, name) {
    txt = txt.replace(/^﻿/, "").replace(/\r/g, "");
    const cues = [];
    if (/\.(ass|ssa)$/i.test(name) || /^\[Script Info\]/m.test(txt)) {
      let fmt = null;
      for (const line of txt.split("\n")) {
        if (/^Format:/i.test(line) && !fmt && /Text/.test(line) && /Start/.test(line)) {
          fmt = line.slice(7).split(",").map((s) => s.trim().toLowerCase());
        } else if (/^Dialogue:/i.test(line) && fmt) {
          const parts = line.slice(9).split(",");
          const text = parts.slice(fmt.length - 1).join(",");
          const st = parts[fmt.indexOf("start")], en = parts[fmt.indexOf("end")];
          const clean = text.replace(/\{[^}]*\}/g, "").replace(/\\N|\\n/g, "\n").replace(/\\h/g, " ").trim();
          if (clean) cues.push({ start: parseTime(st), end: parseTime(en), text: clean });
        }
      }
    } else {
      for (const block of txt.split(/\n{2,}/)) {
        const lines = block.split("\n");
        const i = lines.findIndex((l) => l.includes("-->"));
        if (i < 0) continue;
        const [a, b] = lines[i].split("-->");
        const text = lines.slice(i + 1).join("\n").replace(/<[^>]+>/g, "").replace(/\{\\[^}]*\}/g, "").trim();
        if (text) cues.push({ start: parseTime(a), end: parseTime(b), text });
      }
    }
    return cues.filter((c) => !isNaN(c.start)).sort((x, y) => x.start - y.start);
  }

  function loadSubtitleFile(txt, name) {
    const cues = parseSubtitles(txt, name);
    if (!cues.length) { toast("Aucun sous-titre trouvé dans ce fichier"); return false; }
    fileCues = cues;
    fileName = name;
    hideNative(true);
    toast(`${cues.length} sous-titres chargés (${name})`);
    resetList();
    return true;
  }

  function fileTick() {
    if (!fileCues || !video) return;
    const t = video.currentTime + (settings.offset || 0);
    let lo = 0, hi = fileCues.length - 1, found = [];
    while (lo <= hi) { const m = (lo + hi) >> 1; if (fileCues[m].start <= t) lo = m + 1; else hi = m - 1; }
    for (let i = hi; i >= 0 && i > hi - 6; i--) if (fileCues[i].start <= t && fileCues[i].end > t) found.unshift(fileCues[i]);
    setLine(found.map((c) => c.text).join("\n"), found[0]?.start - (settings.offset || 0), found[found.length - 1]?.end, "Fichier : " + fileName);
  }

  function pickTrack(v) {
    const list = [...v.textTracks].filter((t) => t.kind === "subtitles" || t.kind === "captions");
    return list.find((t) => /^ja/i.test(t.language) || /日本|japan/i.test(t.label)) || null;
  }
  function trackCues() {
    if (!track || !track.cues) return [];
    return [...track.cues].map((c) => ({ start: c.startTime, end: c.endTime, text: (c.text || "").replace(/<[^>]+>/g, "").trim() })).filter((c) => c.text);
  }
  function onCueChange() {
    if (fileCues || liveOn || track !== this) return;
    const cues = [...(this.activeCues || [])];
    const text = cues.map((c) => (c.text || "").replace(/<[^>]+>/g, "")).join("\n");
    setLine(text, cues[0]?.startTime, cues[cues.length - 1]?.endTime, "Piste de la vidéo");
  }
  function attachTrack(v) {
    const t = pickTrack(v);
    if (t === track) return;
    if (track) track.removeEventListener("cuechange", onCueChange);
    track = t;
    if (t) {
      if (t.mode !== "hidden") t.mode = "hidden";
      t.addEventListener("cuechange", onCueChange);
      resetList();
    }
  }

  let nativeStyle = null;
  function hideNative(on) {
    if (!nativeStyle) { nativeStyle = document.createElement("style"); (document.head || document.documentElement).appendChild(nativeStyle); }
    const sels = known.map((k) => k.sel).join(",");
    const css = on && settings.enabled && !hidden ? `${sels}, [data-kotoba-hidden] { opacity: 0 !important; }` : "";
    if (nativeStyle.textContent !== css) nativeStyle.textContent = css;
  }

  function textOf(el) {
    return (el.innerText || el.textContent || "").split("\n").map((s) => s.trim()).filter(Boolean).join("\n");
  }

  // Détection générique : un élément posé sur la vidéo dont le texte japonais change
  const candidates = new Map();
  function genericDetect(records) {
    if (!video) return;
    const vr = video.getBoundingClientRect();
    for (const rec of records) {
      let el = rec.target.nodeType === 3 ? rec.target.parentElement : rec.target;
      if (!el || el === host || el.contains(video) || el === nativeStyle || el === pageStyle) continue;
      const txt = el.textContent || "";
      if (txt.length > 400 || !JP.test(txt)) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || r.bottom < vr.top || r.top > vr.bottom || r.right < vr.left || r.left > vr.right || r.height > vr.height * 0.5) continue;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (p.contains(video)) break;
        const pr = p.getBoundingClientRect();
        if (pr.height > vr.height * 0.5 || (p.textContent || "").length > 400) break;
        el = p;
      }
      const c = candidates.get(el) || { texts: new Set() };
      c.texts.add(textOf(el));
      candidates.set(el, c);
      if (c.texts.size >= 2) {
        domEl = el;
        el.setAttribute("data-kotoba-hidden", "");
        hideNative(true);
        candidates.clear();
        return;
      }
    }
  }

  let pending = [];
  let scheduled = false;
  const observer = new MutationObserver((recs) => {
    if (fileCues || track || liveOn) return;
    pending.push(...recs);
    if (!scheduled) { scheduled = true; requestAnimationFrame(processDom); }
  });

  function processDom() {
    scheduled = false;
    const recs = pending; pending = [];
    if (fileCues || track || liveOn || !video) return;
    if (domSel) {
      const els = [...document.querySelectorAll(domSel)];
      setLine(els.map(textOf).join("\n"), null, null, "Sous-titres du site");
      return;
    }
    for (const k of known) {
      if (document.querySelector(k.sel)) { domSel = k.sel; hideNative(true); processDom(); return; }
    }
    if (domEl && !domEl.isConnected) domEl = null;
    if (!domEl) genericDetect(recs);
    if (domEl) setLine(textOf(domEl), null, null, "Sous-titres du site (détectés)");
  }

  // ---------- Rendu des phrases ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function rubyHTML(furi) {
    return furi.map(([t, r]) => (r ? `<ruby>${esc(t)}<rt>${esc(r)}</rt></ruby>` : esc(t))).join("");
  }
  // Tokens indexés par clé « m:3 » (phrase principale) ou « r12:4 » (ligne 12 du panneau)
  const tokenMap = new Map();
  function tokensHTML(lines, prefix) {
    let html = "", i = 0;
    for (const line of lines) {
      html += '<span class="row">';
      for (const t of line) {
        const key = `${prefix}:${i++}`;
        tokenMap.set(key, t);
        const st = status(t.base);
        const hideFuri = !settings.furiganaKnown && (st === "known" || st === "ignored");
        const cls = `t ${t.kind} ${st}${hideFuri ? " hidefuri" : ""}`;
        const inner = t.furi && settings.furigana ? rubyHTML(t.furi) : esc(t.text);
        html += t.kind === "punct" ? `<span class="${cls}">${esc(t.text)}</span>` : `<span class="${cls}" data-k="${key}">${inner}</span>`;
      }
      html += "</span>";
    }
    return html;
  }

  const seen = new Map(); // lemmes vus dans cette vidéo
  function render() {
    if (!lineEl) return;
    if (popCtx && popCtx.src === "main") hidePopup(true);
    for (const k of [...tokenMap.keys()]) if (k.startsWith("m:")) tokenMap.delete(k);
    if (!current.text) { lineEl.innerHTML = ""; if (rmEl) rmEl.textContent = ""; return; }
    if (!current.lines) { if (rmEl) rmEl.textContent = ""; lineEl.innerHTML = `<span class="row">${esc(current.text).replace(/\n/g, "<br>")}</span>`; return; }
    for (const line of current.lines) for (const t of line) if (t.kind === "word") seen.set(t.base, true);
    lineEl.innerHTML = tokensHTML(current.lines, "m");
    if (rmEl) rmEl.textContent = settings.romaji && !settings.frOnly ? romajiOf(current.lines) : "";
    updateInfo();
  }
  // Rōmaji d'une liste de lignes analysées (une ligne de texte par ligne de sous-titre)
  const romajiOf = (lines) => (window.KotobaRomaji && lines ? lines.map((l) => KotobaRomaji.lineRomaji(l)).filter(Boolean).join("\n") : "");
  function toggleRomaji() {
    saveSettings({ romaji: !settings.romaji });
    applyStyle();
    rerender();
    if (selOpen) showSelRomaji();
    toast(settings.romaji ? "Rōmaji affiché (Maj+O)" : "Rōmaji masqué");
  }
  function rerender() {
    if (current.lines) render();
    if (settings.sidebar) renderList();
  }

  function updateInfo() {
    if (!infoEl) return;
    let total = 0, ok = 0;
    for (const lemma of seen.keys()) { total++; const s = status(lemma); if (s === "known" || s === "ignored") ok++; }
    const pct = total ? Math.round((ok / total) * 100) : 0;
    infoEl.textContent = `Compris ${pct} % · ${total - ok} nouveaux`;
    infoEl.title = `Source : ${sourceName || "aucune"}`;
  }

  // ---------- Panneau « liste des sous-titres » ----------
  // Fichier ou piste : toutes les phrases. Site ou transcription : historique des phrases vues.
  let history = [];
  let listRows = [];          // [{start, end, text, lines}]
  let listKey = "";            // identifie la source affichée
  const analyzed = new Map();  // texte -> lignes analysées
  let userScrolledAt = 0;
  let curRow = -1;

  function addHistory(text, start) {
    const last = history[history.length - 1];
    if (last && last.text === text) return;
    // Transcription : une phrase en cours remplacée par sa version finale
    if (last && liveOn && start != null && last.start != null && Math.abs(last.start - start) < 0.5) history.pop();
    history.push({ start, end: null, text });
    if (history.length > 2000) history.shift();
    if (settings.sidebar && (listKey === "hist" || !listKey)) renderList();
  }

  function sourceRows() {
    if (fileCues) return { key: "file:" + fileName, rows: fileCues.map((c) => ({ start: c.start - (settings.offset || 0), end: c.end - (settings.offset || 0), text: c.text })) };
    const tc = track ? trackCues() : [];
    if (tc.length) return { key: "track:" + tc.length, rows: tc };
    const hist = history.slice(-400);
    return { key: "hist", rows: hist.map((h, i) => ({ ...h, end: h.end ?? hist[i + 1]?.start ?? null })) };
  }

  function resetList() { listKey = ""; if (settings.sidebar) renderList(); }

  async function analyzeRows(rows) {
    const todo = [...new Set(rows.map((r) => r.text).filter((t) => !analyzed.has(t)))];
    for (let i = 0; i < todo.length; i += 120) {
      const chunk = todo.slice(i, i + 120);
      const r = await send({ type: "analyzeMany", texts: chunk });
      (r.items || []).forEach((lines, j) => analyzed.set(chunk[j], lines));
    }
  }

  function fmtTime(s) {
    if (s == null || isNaN(s)) return "";
    s = Math.max(0, Math.floor(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0");
  }

  let rendering = false, renderAgain = false;
  async function renderList() {
    if (!sideEl || !settings.sidebar) return;
    if (rendering) { renderAgain = true; return; }
    rendering = true;
    try {
      const { key, rows } = sourceRows();
      if (key !== listKey) { listKey = key; curRow = -1; }
      if (!rows.length) {
        listRows = [];
        listEl.innerHTML = `<div class="empty">${video ? "Les phrases apparaîtront ici au fil de la vidéo.<br><br>Avec un fichier de sous-titres (bouton 📄), la liste complète s'affiche tout de suite, avec la difficulté de la vidéo." : "Aucune vidéo sur cette page."}</div>`;
        sideInfoEl.textContent = "";
        return;
      }
      if (rows.length > 3 || rows.some((r) => !analyzed.has(r.text))) sideInfoEl.textContent = "Analyse des phrases…";
      await analyzeRows(rows);
      listRows = rows.map((r) => ({ ...r, lines: analyzed.get(r.text) || [] }));
      for (const k of [...tokenMap.keys()]) if (k.startsWith("r")) tokenMap.delete(k);
      let html = "";
      const lemmas = new Map();
      let i1 = 0;
      listRows.forEach((r, idx) => {
        const unknown = new Set();
        for (const line of r.lines) for (const t of line) {
          if (t.kind !== "word") continue;
          lemmas.set(t.base, (lemmas.get(t.base) || 0) + 1);
          if (isUnknown(t)) unknown.add(t.base);
        }
        r.unknown = unknown.size;
        if (r.unknown === 1) i1++;
        html += `<div class="li${r.unknown === 1 ? " i1" : ""}" data-r="${idx}"><span class="tm">${fmtTime(r.start)}</span><span class="tx">${tokensHTML(r.lines, "r" + idx)}${r.unknown === 1 ? '<span class="bd">i+1</span>' : ""}</span></div>`;
      });
      const scroll = listEl.scrollTop;
      listEl.innerHTML = html;
      listEl.scrollTop = scroll;
      listEl.classList.toggle("nofuri", !settings.furigana);
      let total = 0, ok = 0;
      let fresh = 0;
      for (const [l, n] of lemmas) { total += n; const s = status(l); if (s === "known" || s === "ignored") ok += n; else fresh++; }
      const pct = total ? Math.round((ok / total) * 100) : 0;
      sideInfoEl.innerHTML = key === "hist"
        ? `${listRows.length} phrases vues · compréhension <b>${pct} %</b> · <b>${i1}</b> phrases i+1`
        : `Toute la vidéo : compréhension <b>${pct} %</b> · <b>${fresh}</b> mots nouveaux · <b>${i1}</b> phrases i+1 <span title="Phrases avec un seul mot inconnu : idéales pour créer des cartes">ⓘ</span>`;
      applyFilter();
      curRow = -1;
      highlightRow(true);
    } finally {
      rendering = false;
      if (renderAgain) { renderAgain = false; renderList(); }
    }
  }

  function applyFilter() {
    const f = root.querySelector(".flt").value;
    listEl.querySelectorAll(".li").forEach((el) => {
      const r = listRows[+el.dataset.r];
      el.classList.toggle("hide", !!r && ((f === "i1" && r.unknown !== 1) || (f === "new" && !r.unknown)));
    });
  }

  function highlightRow(force) {
    if (!settings.sidebar || !listRows.length || !video) return;
    const t = video.currentTime;
    let idx = -1;
    for (let i = listRows.length - 1; i >= 0; i--) {
      const r = listRows[i];
      if (r.start != null && r.start <= t + 0.05) { idx = (r.end == null || t < r.end + 0.4 || i === listRows.length - 1) ? i : -1; break; }
    }
    if (listKey === "hist" && current.text) idx = listRows.map((r) => r.text).lastIndexOf(current.text);
    if (idx === curRow && !force) return;
    curRow = idx;
    listEl.querySelectorAll(".li.cur").forEach((el) => el.classList.remove("cur"));
    const el = idx >= 0 ? listEl.querySelector(`.li[data-r="${idx}"]`) : null;
    if (el) {
      el.classList.add("cur");
      if (Date.now() - userScrolledAt > 4000) el.scrollIntoView({ block: "center", behavior: force ? "auto" : "smooth" });
    }
  }

  function onListClick(e) {
    const w = e.target.closest(".t[data-k]");
    if (w) return openFromEl(w);
    const li = e.target.closest(".li");
    if (!li || !video) return;
    const r = listRows[+li.dataset.r];
    if (!r || r.start == null) return;
    if (isNetflix) return toast("Netflix ne permet pas de sauter à une phrase");
    video.currentTime = Math.max(0, r.start + 0.01);
    userScrolledAt = 0;
  }

  function toggleSidebar(on) {
    ensureUI();
    sideEl.classList.toggle("show", !!on);
    applyStyle();
    if (on) { listKey = ""; renderList(); }
  }

  // ---------- Page de lecture des podcasts (podcast.html) : mêmes mots cliquables, même fenêtre de définition ----------
  let pageHooks = null;
  if (location.protocol.endsWith("-extension:"))
    window.__kotobaReader = {
      ready,
      // hooks : { ctx(el) -> { sentence, start, url, title }, pause(), resume(), rerender() }
      attach(hooks) { pageHooks = hooks; },
      tokens(lines, prefix) { return tokensHTML(lines, prefix); },
      over: (e) => onWordOver(e),
      leave: () => scheduleHide(),
      click(e) { const t = e.target.closest(".t[data-k]"); if (t) openFromEl(t); },
      hide: () => hidePopup(),
    };

  // ---------- Fenêtre de définition ----------
  // popCtx : { token, sentence, start, src: "main" | "list" | "web", anchor: () => DOMRect, el? }
  let hideTimer = null, overTimer = null, pausedByUs = false, popCtx = null, popEntries = [], popRank = 0, popAnchorEl = null;

  function ctxFromEl(el) {
    const key = el.dataset.k;
    const token = tokenMap.get(key);
    if (!token) return null;
    if (key.startsWith("p") && pageHooks) return { token, src: "pod", el, ...pageHooks.ctx(el) };
    if (key.startsWith("m:")) return { token, sentence: current.text, start: current.start, src: "main", el };
    if (key.startsWith("c:")) return { token, sentence: coach.text.replace(/\n/g, " "), start: coach.start, src: "main", el };
    if (key.startsWith("s:")) return { token, sentence: selText.replace(/\n/g, " "), start: null, src: "web", offset: key, el };
    const r = listRows[+key.slice(1, key.indexOf(":"))];
    return { token, sentence: r ? r.text : "", start: r ? r.start : null, src: "list", el };
  }
  function openFromEl(el) { const c = ctxFromEl(el); if (c) showPopup(c); }

  function onWordOver(e) {
    const el = e.target.closest(".t[data-k]");
    if (!el) return;
    cancelHide();
    clearTimeout(overTimer);
    overTimer = setTimeout(() => openFromEl(el), 120);
  }
  function cancelHide() { clearTimeout(hideTimer); }
  function scheduleHide() { clearTimeout(overTimer); clearTimeout(hideTimer); hideTimer = setTimeout(() => hidePopup(), 350); }
  function hidePopup(keepPlaying) {
    if (!popEl) return;
    popEl.classList.remove("show");
    popAnchorEl?.classList.remove("active");
    popAnchorEl = null;
    if (popCtx && popCtx.src === "web") clearWebHighlight();
    popCtx = null;
    if (keepPlaying) return;
    // tant que le pointeur reste sur les sous-titres ou leur barre de boutons, la vidéo reste en pause
    if (inWrap) return;
    resumeIfPausedByUs();
  }
  let inWrap = false;
  function resumeIfPausedByUs() {
    pageHooks?.resume();
    if (pausedByUs && video && video.paused) video.play().catch(() => {});
    pausedByUs = false;
  }

  function sameToken(a, b) { return a && b && a.token === b.token && a.src === b.src && a.sentence === b.sentence && a.offset === b.offset; }

  async function showPopup(ctx) {
    ensureUI();
    if (popEl.classList.contains("show") && sameToken(popCtx, ctx)) return;
    popAnchorEl?.classList.remove("active");
    popAnchorEl = ctx.el || null;
    popAnchorEl?.classList.add("active");
    if (ctx.src !== "web" && settings.pauseOnHover && video && !video.paused) { video.pause(); pausedByUs = true; }
    if (ctx.src === "pod" && settings.pauseOnHover) pageHooks.pause();
    popCtx = ctx;
    stat.lookups++;
    const t = ctx.token;
    popEl.innerHTML = `<div class="hw">${esc(t.text)}</div><div class="muted">Recherche…</div>`;
    popEl.classList.add("show");
    positionPopup(ctx);
    const r = await send({ type: "lookup", token: t });
    if (popCtx !== ctx) return;
    popEntries = r.entries || [];
    popRank = r.rank || 0;
    popPitch = r.pitch || {};
    drawPopup(ctx);
    positionPopup(ctx);
  }

  // Accent de hauteur du mot (forme du dictionnaire) : dessin + type, et les autres accents possibles
  let popPitch = {};
  function pitchBlock(word, rd, t) {
    if (settings.pitch === false || !window.KotobaPitch) return "";
    const acc = popPitch[KotobaAnalyzer_kataToHira(rd)];
    if (!acc || !acc.length) return "";
    const a = KotobaPitch.accent(KotobaAnalyzer_kataToHira(rd), acc[0]);
    const others = acc.slice(1).map((n) => KotobaPitch.accent(rd, n).circled).join(" ");
    const conj = t && t.text && t.text !== word && t.base === word ? ` · forme du dictionnaire « ${esc(word)} »` : "";
    return `<div class="pa">${KotobaPitch.accentSVG(KotobaAnalyzer_kataToHira(rd), acc[0], { scale: 1 })}<div class="pal">accent : ${esc(a.jp)} ${a.circled}${others ? ` <span title="autres prononciations admises">(aussi ${others})</span>` : ""}${conj}</div></div>`;
  }
  const KotobaAnalyzer_kataToHira = (s) => String(s || "").replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

  function drawPopup(ctx) {
    const t = ctx.token;
    const st = status(t.base);
    const stLabel = { new: "nouveau", learning: "en cours", known: "connu", ignored: "ignoré" }[st];
    const e0 = popEntries[0];
    const fq = freqLabel(popRank);
    const tags = `<div class="tags"><span class="tag st-${st}">${stLabel}</span>${fq ? `<span class="tag ${fq.cls}" title="Rang de fréquence dans les sous-titres, le web et Wikipédia">${esc(fq.text)}</span>` : e0 && e0.c ? '<span class="tag c">courant</span>' : ""}</div>`;
    let head;
    let word = t.base;
    if (e0) {
      word = e0.u || !e0.k ? e0.r[0] : (e0.k.includes(t.base) ? t.base : e0.k[0]);
      const rd = e0.r.includes(t.baseReading) ? t.baseReading : e0.r[0];
      const furi = word !== rd ? `<ruby>${esc(word)}<rt>${esc(rd)}</rt></ruby>` : esc(word);
      const rom = settings.romaji && window.KotobaRomaji ? KotobaRomaji.tokenRomaji({ text: word, reading: rd, pos: t.pos, kind: "word" }) : "";
      head = `<div class="hw">${furi}</div>${rom ? `<div class="rom">${esc(rom)}</div>` : ""}${pitchBlock(word, rd, t)}${tags}`;
    } else {
      head = `<div class="hw">${esc(t.base)}</div>${tags}<div class="muted" style="margin-top:6px">Pas trouvé dans le dictionnaire.</div>`;
    }
    let conj = "";
    if (t.conj && t.conj.length) {
      conj = `<div class="conj"><b>${esc(t.text)}</b> = <b>${esc(word)}</b>${t.conj.map((c) => `<span class="ar">→</span><span class="st">${esc(c)}</span>`).join("")}</div>`;
    } else if (t.text !== word && e0) {
      conj = `<div class="alt" style="margin-top:4px">vu : ${esc(t.text)}</div>`;
    }
    const body = popEntries.map((e, i) => {
      const forms = (e.k || []).concat(e.r);
      const senses = e.s.map(([p, g]) => `<li>${p ? `<span class="pos">${esc(p)}</span>` : ""}${esc(g)}</li>`).join("");
      return `<div class="ent">${i > 0 ? `<div><b>${esc(forms[0])}</b> <span class="rd">${esc(e.r[0])}</span></div>` : forms.length > 1 ? `<div class="alt">${esc(forms.join(" · "))}</div>` : ""}<ol>${senses}</ol></div>`;
    }).join("");
    const sentence = (ctx.sentence || "").replace(/\n/g, " ");
    const ctxLine = ctx.src !== "main" && sentence ? `<div class="ctx">${esc(sentence).replace(esc(t.text), `<b>${esc(t.text)}</b>`)}</div>` : "";
    popEl.innerHTML = `${head}${conj}${body}${ctxLine}
      <div class="tr"></div>
      <div class="acts">
        <button class="primary" data-a="card">＋ Carte</button>
        <button data-a="known">✓ Connu</button>
        <button data-a="ignored">Ignorer</button>
        ${st !== "new" ? '<button data-a="reset">Réinitialiser</button>' : ""}
        <button data-a="say" title="Écouter">🔊</button>
        <button data-a="tr" title="Traduire la phrase">Traduire</button>
      </div>`;
  }

  function positionPopup(ctx) {
    const r = ctx.el ? ctx.el.getBoundingClientRect() : ctx.rect;
    if (!r) return;
    const w = 360;
    let left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8);
    if (ctx.src === "list") left = Math.max(8, r.left - w - 16);
    popEl.style.left = left + "px";
    const h = popEl.offsetHeight || 200;
    let top;
    if (ctx.src === "list") top = Math.min(Math.max(8, r.top - 20), innerHeight - h - 8);
    else if (ctx.src === "web") top = r.bottom + 8 + h < innerHeight ? r.bottom + 8 : Math.max(8, r.top - h - 8);
    else top = r.top - h - 10 > 8 ? r.top - h - 10 : Math.min(r.bottom + 10, innerHeight - h - 8);
    popEl.style.top = top + "px";
  }

  function speak(text) {
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "ja-JP";
      const v = speechSynthesis.getVoices().find((x) => /^ja/i.test(x.lang));
      if (v) u.voice = v;
      speechSynthesis.speak(u);
    } catch {}
  }

  function screenshot() {
    try {
      const w = 480, h = Math.round((video.videoHeight / video.videoWidth) * w) || 270;
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(video, 0, 0, w, h);
      const url = c.toDataURL("image/jpeg", 0.7);
      return url.length > 3000 ? url : "";
    } catch { return ""; }
  }

  function sourceUrl(start) {
    try {
      const u = new URL(location.href);
      if (/youtube\.com$/.test(u.hostname) && video && start != null) u.searchParams.set("t", Math.floor(start) + "s");
      return u.href;
    } catch { return location.href; }
  }

  async function translateInto(box, text, valid = () => true) {
    box.classList.add("show");
    box.textContent = "Traduction…";
    const r = await send({ type: "translate", text });
    if (!valid()) return;
    if (r && r.text) { box.textContent = r.text; return; }
    box.innerHTML = `Traduction indisponible. <a style="color:#93c5fd" target="_blank" href="https://www.deepl.com/translator#ja/fr/${encodeURIComponent(text)}">Ouvrir dans DeepL ↗</a>`;
  }
  const translateInPopup = (text) => translateInto(popEl.querySelector(".tr"), text);

  async function onPopAction(e) {
    const a = e.target.closest("button")?.dataset.a;
    if (!a || !popCtx) return;
    const ctx = popCtx;
    const t = ctx.token;
    const e0 = popEntries[0];
    const sentence = (ctx.sentence || "").replace(/\n/g, " ");
    if (a === "say") return speak(t.text);
    if (a === "tr") return translateInPopup(sentence);
    if (a === "known" || a === "ignored") { await send({ type: "setStatus", lemma: t.base, status: a }); toast(a === "known" ? `« ${t.base} » marqué comme connu` : `« ${t.base} » ignoré`); }
    if (a === "reset") await send({ type: "setStatus", lemma: t.base, status: null });
    if (a === "card") {
      const pod = ctx.src === "pod";
      const fromVideo = !pod && ctx.src !== "web" && video;
      const card = {
        lemma: t.base,
        text: t.text,
        reading: e0 ? (e0.r.includes(t.baseReading) ? t.baseReading : e0.r[0]) : t.baseReading,
        meaning: e0 ? e0.s.slice(0, 3).map((s) => s[1]).join(" / ") : "",
        sentence,
        url: pod ? ctx.url : fromVideo ? sourceUrl(ctx.start) : location.href,
        title: pod ? ctx.title : document.title,
        time: (pod || fromVideo) && ctx.start != null ? Math.floor(ctx.start) : 0,
        image: fromVideo ? screenshot() : "",
        rank: popRank || 0,
      };
      const r = await send({ type: "addCard", card });
      toast(r.duplicate ? "Ce mot a déjà une carte" : r.ok ? `Carte créée : ${t.base}` : "Erreur : " + (r.error || "?"));
    }
    hidePopup();
  }

  function replay() {
    if (!video || current.start == null || isNetflix) { if (isNetflix) toast("Rejouer n'est pas possible sur Netflix"); return; }
    video.currentTime = Math.max(0, current.start - 0.05);
    video.play().catch(() => {});
  }

  // ---------- Lecture sur tout le web : Maj + survol d'un texte japonais ----------
  let pageStyle = null, webBusy = false, webLast = 0, webPending = null, hlBoxes = [];
  // Surlignage du mot survolé : rectangles dessinés dans notre calque (l'API Highlight
  // n'est pas rendue depuis le monde isolé d'une extension)
  function setWebHighlight(range) {
    clearWebHighlight();
    for (const r of range.getClientRects()) {
      const b = document.createElement("div");
      b.className = "hl";
      Object.assign(b.style, { left: r.left - 1 + "px", top: r.top + "px", width: r.width + 2 + "px", height: r.height + "px" });
      root.appendChild(b);
      hlBoxes.push(b);
    }
  }
  function clearWebHighlight() { hlBoxes.forEach((b) => b.remove()); hlBoxes = []; }

  function caretAt(x, y) {
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      return p ? { node: p.offsetNode, offset: p.offset } : null;
    }
    const r = document.caretRangeFromPoint && document.caretRangeFromPoint(x, y);
    return r ? { node: r.startContainer, offset: r.startOffset } : null;
  }

  // Caractère japonais réellement sous le pointeur : { node, data, off } ou null
  function pointChar(x, y) {
    const c = caretAt(x, y);
    if (!c || !c.node || c.node.nodeType !== 3) return null;
    const node = c.node, data = node.data;
    let off = c.offset;
    if (off >= data.length) off = data.length - 1;
    if (off < 0) return null;
    // Le navigateur renvoie le caractère le plus proche même hors du texte :
    // on vérifie que le pointeur est vraiment sur le caractère (ou celui d'avant)
    const charRect = (o) => {
      const pr = document.createRange();
      pr.setStart(node, o); pr.setEnd(node, o + 1);
      return pr.getBoundingClientRect();
    };
    const inside = (r) => r.width > 0 && x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 2 && y <= r.bottom + 2;
    if (!inside(charRect(off))) {
      if (off > 0 && inside(charRect(off - 1))) off--;
      else return null;
    }
    if (!JP.test(data[off] || "")) return null;
    return { node, data, off };
  }

  async function webLookup(x, y) {
    const pc = pointChar(x, y);
    if (!pc) return false;
    const { node, data, off } = pc;
    const gen = webGen; // invalidé dès qu'une sélection commence
    // Phrase autour du curseur
    const stops = /[。！？!?\n]/;
    let s = off, e = off;
    while (s > 0 && !stops.test(data[s - 1]) && off - s < 80) s--;
    while (e < data.length && !stops.test(data[e]) && e - off < 80) e++;
    if (e < data.length) e++;
    const raw = data.slice(s, e);
    const lead = raw.length - raw.trimStart().length;
    const sentence = raw.trim();
    const pos = off - s - lead;
    if (pos < 0 || !sentence) return false;
    const r = await send({ type: "analyze", text: sentence.replace(/\n/g, " ") });
    if (drag || gen !== webGen) return false; // une sélection a commencé pendant l'analyse
    const toks = (r.lines || [])[0] || [];
    let acc = 0, hit = null, hitStart = 0;
    for (const t of toks) {
      if (pos >= acc && pos < acc + t.text.length) { hit = t; hitStart = acc; break; }
      acc += t.text.length;
    }
    if (!hit || hit.kind === "punct") return false;
    const ctx = { token: hit, sentence, start: null, src: "web", offset: s + lead + hitStart, node };
    if (popCtx && popCtx.src === "web" && popCtx.node === node && popCtx.offset === ctx.offset && popEl.classList.contains("show")) { cancelHide(); return true; }
    const range = document.createRange();
    try {
      range.setStart(node, s + lead + hitStart);
      range.setEnd(node, Math.min(data.length, s + lead + hitStart + hit.text.length));
    } catch { return false; }
    ctx.rect = range.getBoundingClientRect();
    if (gen !== webGen) return false;
    ensureUI();
    cancelHide();
    await showPopup(ctx);
    if (gen !== webGen && popCtx === ctx) { hidePopup(true); return false; }
    if (popCtx === ctx) setWebHighlight(range);
    return true;
  }

  addEventListener("scroll", (e) => {
    if (e.target === host) return; // défilement à l'intérieur de notre panneau
    if (popCtx && popCtx.src === "web") hidePopup();
    if (selOpen) closeSel();
  }, { passive: true, capture: true });

  function inOurUI(e) { return host && e.composedPath().includes(host); }

  document.addEventListener("mousemove", (e) => {
    if (!alive() || !settings.enabled || !settings.webLookup) return;
    if (drag) return dragMove(e);
    if (!e.shiftKey) {
      if (popCtx && popCtx.src === "web" && !inOurUI(e)) scheduleHide();
      return;
    }
    if (inOurUI(e)) return;
    webPending = [e.clientX, e.clientY];
    const now = Date.now();
    if (webBusy || now - webLast < 60) return;
    webBusy = true; webLast = now;
    const [x, y] = webPending;
    webLookup(x, y).then((found) => { if (!found && popCtx && popCtx.src === "web") scheduleHide(); }).finally(() => { webBusy = false; });
  }, { passive: true, capture: true });

  // ---------- Sélection sur tout le web : Maj + glisser (texte libre) ou Maj + clic (phrase entière) ----------
  // On pilote la sélection nous-mêmes : un Maj + clic natif étend l'ancienne sélection au lieu d'en commencer une.
  let webGen = 0, selOpen = false, selReq = 0, selText = "", drag = null, swallowClickAt = 0, selTick = 0;
  const SEL_MAX = 500;

  function setDragSelection(d, c) {
    const sel = getSelection();
    let cmp = 0;
    if (c && c.node) {
      try { const ar = document.createRange(); ar.setStart(d.node, d.off); ar.setEnd(d.node, d.off + 1); cmp = ar.comparePoint(c.node, c.offset); } catch { cmp = 0; }
    }
    try {
      if (cmp === 0) sel.setBaseAndExtent(d.node, d.off, d.node, d.off + 1);
      else if (cmp > 0) sel.setBaseAndExtent(d.node, d.off, c.node, c.offset);
      else sel.setBaseAndExtent(d.node, d.off + 1, c.node, c.offset);
    } catch {}
  }

  document.addEventListener("mousedown", (e) => {
    if (!alive() || !settings.enabled || !settings.webLookup) return;
    if (inOurUI(e)) return;
    if (selOpen) closeSel();
    if (!e.shiftKey || e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey) return;
    const tg = e.target;
    if (tg && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName))) return;
    const pc = pointChar(e.clientX, e.clientY);
    if (!pc) return; // pas sur du texte japonais : le navigateur fait son travail habituel
    e.preventDefault();
    clearTimeout(overTimer);
    webGen++;
    hidePopup(true);
    drag = { node: pc.node, data: pc.data, off: pc.off, x: e.clientX, y: e.clientY, moved: false };
    setDragSelection(drag, null);
  }, true);

  function dragMove(e) {
    const d = drag;
    if (!(e.buttons & 1)) return endDrag(e); // bouton relâché hors de la page
    if (!d.moved && (e.clientX - d.x) ** 2 + (e.clientY - d.y) ** 2 > 25) d.moved = true;
    if (!d.moved) return;
    const now = Date.now();
    if (now - selTick < 25) return;
    selTick = now;
    setDragSelection(d, caretAt(e.clientX, e.clientY));
  }

  function endDrag(e) {
    const d = drag;
    drag = null;
    if (!d) return;
    webGen++;
    swallowClickAt = Date.now();
    const sel = getSelection();
    if (d.moved && e) setDragSelection(d, caretAt(e.clientX, e.clientY)); // position finale exacte (les déplacements trop rapprochés sont ignorés)
    if (!d.moved) {
      // simple clic : la phrase entière autour du mot
      const stops = /[。！？!?\n]/;
      let s = d.off, e = d.off;
      while (s > 0 && !stops.test(d.data[s - 1]) && d.off - s < 200) s--;
      while (e < d.data.length && !stops.test(d.data[e]) && e - d.off < 200) e++;
      if (e < d.data.length) e++;
      while (s < e && /\s/.test(d.data[s])) s++;
      while (e > s && /\s/.test(d.data[e - 1])) e--;
      try { sel.setBaseAndExtent(d.node, s, d.node, e); } catch {}
    }
    openSel(sel);
  }

  document.addEventListener("mouseup", (e) => { if (drag) { e.preventDefault(); endDrag(e); } }, true);
  // Le clic qui suit une sélection ne doit pas suivre un lien (Maj + clic ouvre une nouvelle fenêtre)
  document.addEventListener("click", (e) => {
    if (Date.now() - swallowClickAt < 500) { e.preventDefault(); e.stopImmediatePropagation(); swallowClickAt = 0; }
  }, true);

  function closeSel() {
    selOpen = false;
    selReq++;
    if (selEl) selEl.classList.remove("show");
    if (popCtx && popCtx.src === "web") hidePopup(true);
  }

  function positionSel(first, last) {
    const w = selEl.offsetWidth || 420, h = selEl.offsetHeight || 200;
    const left = Math.min(Math.max(8, first.left), Math.max(8, innerWidth - w - 8));
    let top = last.bottom + 8;
    if (top + h > innerHeight - 8) top = first.top - h - 8 > 8 ? first.top - h - 8 : Math.max(8, innerHeight - h - 8);
    selEl.style.left = left + "px";
    selEl.style.top = top + "px";
  }

  async function openSel(sel) {
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    let text = sel.toString();
    const frag = range.cloneContents();
    if (frag.querySelector && frag.querySelector("rt")) { // furigana du site (ruby) : on ne garde que le texte de base
      frag.querySelectorAll("rt,rp").forEach((n) => n.remove());
      text = frag.textContent;
    }
    if (!text.trim()) text = range.toString();
    text = text.replace(/[\u200b\u00ad]/g, "").replace(/[ \t\u3000]*\n[ \t\u3000]*/g, "\n").replace(/\n{2,}/g, "\n").replace(/[ \t]+/g, " ").trim();
    if (!JP.test(text)) { ensureUI(); toast("Aucun texte japonais dans la sélection"); return; }
    if (text.length > SEL_MAX) { text = text.slice(0, SEL_MAX); ensureUI(); toast(`Sélection tronquée à ${SEL_MAX} caractères`); }
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    const bb = range.getBoundingClientRect();
    const first = rects[0] || bb, last = rects[rects.length - 1] || bb;
    ensureUI();
    hidePopup(true);
    const my = ++selReq;
    selOpen = true;
    selText = text;
    selEl.classList.toggle("nofuri", !settings.furigana);
    selLines = null;
    selEl.innerHTML = `<div class="sx">${esc(text).replace(/\n/g, "<br>")}</div><div class="sr"></div><div class="si"></div>
      <div class="tr show">Traduction…</div>
      <div class="acts">
        <button class="primary" data-a="say" title="Écouter">🔊 Écouter</button>
        <button data-a="copytr" title="Copier la traduction">⧉ Trad.</button>
        <button data-a="copysrc" title="Copier le texte japonais">⧉ JP</button>
        <button data-a="romaji" title="Rōmaji (Maj+O)">Rōmaji</button>
        <button data-a="deepl" title="Ouvrir dans DeepL">DeepL ↗</button>
        <button data-a="x" title="Fermer (Échap)">✕</button>
      </div>`;
    selEl.classList.add("show");
    positionSel(first, last);
    translateInto(selEl.querySelector(".tr"), text.replace(/\n/g, " "), () => my === selReq).then(() => { if (my === selReq) positionSel(first, last); });
    const r = await send({ type: "analyze", text });
    if (my !== selReq || !r || !r.lines) return;
    for (const k of [...tokenMap.keys()]) if (k.startsWith("s:")) tokenMap.delete(k);
    selLines = r.lines;
    selEl.querySelector(".sx").innerHTML = tokensHTML(r.lines, "s");
    showSelRomaji();
    const words = r.lines.flat().filter((t) => t.kind === "word");
    const fresh = new Set(words.filter((t) => status(t.base) === "new").map((t) => t.base)).size;
    selEl.querySelector(".si").textContent = words.length ? `${fresh} mot${fresh > 1 ? "s" : ""} nouveau${fresh > 1 ? "x" : ""} sur ${new Set(words.map((t) => t.base)).size} · clique ou survole un mot pour sa définition` : "";
    positionSel(first, last);
  }

  let selLines = null;
  function showSelRomaji() {
    if (!selEl) return;
    const sr = selEl.querySelector(".sr");
    if (sr) sr.textContent = settings.romaji && selLines ? romajiOf(selLines) : "";
    const b = selEl.querySelector('[data-a="romaji"]');
    if (b) b.classList.toggle("on", !!settings.romaji);
  }

  function onSelClick(e) {
    const w = e.target.closest(".t[data-k]");
    if (w) return openFromEl(w);
    const a = e.target.closest("button")?.dataset.a;
    if (!a) return;
    const tr = selEl.querySelector(".tr");
    if (a === "x") closeSel();
    else if (a === "romaji") toggleRomaji();
    else if (a === "say") speak(selText);
    else if (a === "copysrc") navigator.clipboard?.writeText(selText).then(() => toast("Texte copié"));
    else if (a === "copytr") navigator.clipboard?.writeText(tr ? tr.textContent : "").then(() => toast("Traduction copiée"));
    else if (a === "deepl") window.open("https://www.deepl.com/translator#ja/fr/" + encodeURIComponent(selText.replace(/\n/g, " ")), "_blank", "noopener");
  }

  // ---------- Coach de prononciation (Maj+S) ----------
  // Écouter la phrase de la vidéo, la répéter au micro, comparer : ce que la reconnaissance a compris (par mores)
  // et la mélodie de la voix (intonation) face à celle de l'acteur.
  const coach = { open: false, text: "", start: null, end: null, lines: null, rows: [], idx: -1, orig: null, origFail: "", mine: null, score: null, heard: "", engine: "", recId: 0, recording: false, busy: false, playing: null };
  const ENGINE_NAMES = { local: "Whisper local", whisper: "Whisper API", chrome: "reconnaissance de Chrome" };

  function coachEnd(r) {
    if (r.end != null && r.end > r.start + 0.3) return Math.min(r.end, r.start + 15);
    const len = (r.text || "").replace(/\s/g, "").length;
    return r.start + Math.min(15, Math.max(1.8, len * 0.2));
  }

  function toggleCoach() { if (coach.open) closeCoach(); else openCoach(); }

  async function openCoach() {
    if (!current.text) { ensureUI(); toast("Attends qu'une phrase japonaise s'affiche, puis appuie sur Maj+S"); return; }
    ensureUI();
    hidePopup(true);
    if (video && !video.paused) video.pause();
    pausedByUs = false; // pause voulue : on ne relance pas la vidéo en quittant les sous-titres
    coach.open = true;
    coach.rows = sourceRows().rows.filter((r) => r.text && r.start != null);
    let idx = coach.rows.findIndex((r) => r.text === current.text && Math.abs(r.start - (current.start ?? -99)) < 1.5);
    if (idx < 0) idx = coach.rows.findIndex((r) => r.text === current.text);
    coach.idx = idx;
    await coachSetTarget(idx >= 0 ? coach.rows[idx] : { text: current.text, start: current.start, end: current.end }, current.lines);
  }

  function closeCoach() {
    coach.open = false;
    if (coach.recording) send({ type: "coachCancel" });
    coach.recording = false;
    coach.recId++;
    stopOrig();
    if (coachEl) coachEl.classList.remove("show");
    if (popCtx && popCtx.el && coachEl && coachEl.contains(popCtx.el)) hidePopup(true);
  }

  async function coachSetTarget(row, lines) {
    coach.text = row.text;
    coach.start = row.start ?? null;
    coach.end = coach.start != null ? coachEnd(row) : null;
    coach.lines = lines || null;
    coach.orig = null; coach.origFail = ""; coach.mine = null; coach.score = null; coach.heard = ""; coach.engine = ""; coach.result = null; coach.pitch = null; coach.accent = null;
    coachRender();
    if (!coach.lines) {
      const r = await send({ type: "analyze", text: row.text });
      if (coach.text !== row.text) return;
      coach.lines = r.lines || [];
    }
    coachRender();
    // accent de hauteur des mots de la phrase (forme du dictionnaire)
    coach.pitch = null;
    if (settings.pitch !== false) {
      const words = [];
      for (const t of coach.lines.flat()) if (t.kind === "word" && t.base && /[一-鿿々ァ-ヶぁ-ゖ]/.test(t.base) && !words.some((w) => w.word === t.base)) words.push({ word: t.base, reading: t.baseReading || t.reading || "" });
      const pr = words.length ? await send({ type: "pitchMany", items: words.slice(0, 12) }) : { items: [] };
      if (coach.text !== row.text) return;
      coach.pitch = words.slice(0, 12).map((w, i) => Object.assign({ acc: (pr.items || [])[i] }, w)).filter((w) => w.acc && w.acc.length && w.reading);
      coachRender();
    }
  }

  function coachPlace() {
    const r = video ? video.getBoundingClientRect() : null;
    const w = coachEl.offsetWidth || 460;
    const left = r && r.width > 500 ? Math.min(innerWidth - w - 8, Math.max(8, r.left + 16)) : Math.max(8, innerWidth - w - 16);
    const top = r && r.height > 300 ? Math.max(8, r.top + 16) : 16;
    coachEl.style.left = left + "px";
    coachEl.style.top = top + "px";
  }

  function coachRender() {
    if (!coachEl) return;
    for (const k of [...tokenMap.keys()]) if (k.startsWith("c:")) tokenMap.delete(k);
    const canOrig = !!video && coach.start != null && !isNetflix;
    const res = coach.result;
    let target = coach.lines ? tokensHTML(coach.lines, "c") : esc(coach.text);
    const rom = settings.romaji && coach.lines && window.KotobaRomaji ? coach.lines.map((l) => KotobaRomaji.lineRomaji(l)).join(" ") : "";
    const navOk = coach.rows.length > 1 && coach.idx >= 0;
    coachEl.classList.toggle("nofuri", !settings.furigana);
    coachEl.innerHTML = `<header><b>🎤 Coach de prononciation</b>
        <button data-a="prev" title="Phrase précédente" ${navOk && coach.idx > 0 ? "" : "disabled"}>◀</button>
        <button data-a="next" title="Phrase suivante" ${navOk && coach.idx < coach.rows.length - 1 ? "" : "disabled"}>▶</button>
        <button data-a="x" title="Fermer (Échap)">✕</button></header>
      <div class="ct">${target}</div>${rom ? `<div class="crm">${esc(rom)}</div>` : ""}
      ${coach.pitch && coach.pitch.length ? `<div class="cpa" title="Accent de hauteur de chaque mot (forme du dictionnaire) : rouge = haut, bleu = bas, ▼ = le ton descend">${coach.pitch.map((w) => { const rd = KotobaAnalyzer_kataToHira(w.reading); const a = KotobaPitch.accent(rd, w.acc[0]); return `<div>${KotobaPitch.accentSVG(rd, w.acc[0], { scale: 0.85 })}<small>${esc(w.word)} ${a.circled}</small></div>`; }).join("")}</div>` : ""}
      <div class="cb">
        <button data-a="orig" ${canOrig ? "" : `disabled title="${isNetflix ? "Netflix ne permet pas de rejouer un passage" : "Pas de minutage pour cette phrase"}"`}>🔊 Original</button>
        <button data-a="rec" class="${coach.recording ? "rec" : "primary"}">${coach.recording ? "⏹ J'ai fini" : "🎤 Répéter"}</button>
        <button data-a="mine" ${coach.mine ? "" : "disabled"}>▶ Ma voix</button>
        <label title="Joue la phrase de la vidéo, puis ouvre le micro tout seul"><input type="checkbox" data-a="chain" ${settings.coachChain !== false && canOrig ? "checked" : ""} ${canOrig ? "" : "disabled"}> original puis micro</label>
      </div>
      <div class="cm${coach.recording ? " on" : ""}"><i></i></div>
      <div class="msg"></div>
      <div class="cr"></div>
      ${coachChart()}
      <div class="hint">Le score indique ce que la reconnaissance vocale a compris, syllabe par syllabe : elle corrige parfois une prononciation approximative. La courbe compare ta mélodie (en demi-tons) à celle de la vidéo. L'accent est estimé en répartissant les mores sur ta phrase : c'est une indication, pas une mesure exacte.</div>`;
    if (res) coachRenderResult();
    coachEl.classList.add("show");
    coachPlace();
  }

  function coachMsg(html) { const m = coachEl && coachEl.querySelector(".msg"); if (m) m.innerHTML = html || ""; }

  function coachRenderResult() {
    const r = coach.result, box = coachEl.querySelector(".cr");
    if (!r || !box) return;
    // couleur de chaque mot de la phrase visée
    for (const [k, s] of Object.entries(r.tokens)) {
      const [li, ti] = k.split(":");
      const idx = coach.lines.slice(0, +li).reduce((a, l) => a + l.length, 0) + +ti;
      const el = coachEl.querySelector(`.ct .t[data-k="c:${idx}"]`);
      if (el) el.classList.add(s.state);
    }
    const pct = Math.round(r.score * 100);
    const col = pct >= 92 ? "#86efac" : pct >= 78 ? "#bef264" : pct >= 55 ? "#fcd34d" : "#fca5a5";
    let chips = "", cur = null, group = "";
    for (const o of r.ops) {
      if (o.tok !== cur) { if (group) chips += `<span class="w">${group}</span>`; group = ""; cur = o.tok; }
      group += `<i class="${o.op === "ok" ? "" : o.op}" title="${o.op === "ok" ? "bien entendu" : o.op === "sub" ? "entendu : " + esc(o.got) : "pas entendu"}">${esc(o.m)}</i>`;
    }
    if (group) chips += `<span class="w">${group}</span>`;
    box.innerHTML = `<div class="cs"><span class="sc" style="color:${col}">${pct} %</span><span>${esc(KotobaPitch.verdict(r.score))}</span></div>
      <div class="heard">Entendu : « ${esc(coach.heard)} » <span style="color:#64748b">(${esc(ENGINE_NAMES[coach.engine] || coach.engine)})</span></div>
      <div class="mo">${chips}</div>${coachAccentHTML()}`;
  }

  // Ton accent, mot par mot (courbe de ta voix comparée à l'accent du dictionnaire) ; l'acteur sert de repère
  function coachAccentHTML() {
    if (settings.pitch === false || !coach.pitch || !coach.pitch.length || !coach.mine) return "";
    const me = KotobaPitch.judgeAccent(coach.mine, coach.lines, coach.pitch);
    coach.accent = me;
    if (!me) return "";
    if (me.unreliable) return `<div class="cacc"><b>Accent</b> : pas assez de voix détectée pour en juger.</div>`;
    if (!me.words.length) return "";
    const ref = coach.orig ? KotobaPitch.judgeAccent(coach.orig, coach.lines, coach.pitch) : null;
    const refTxt = ref && !ref.unreliable && ref.words.length ? ` <span class="muted" title="Même mesure sur la voix de la vidéo : si l'acteur « rate » aussi, la mesure est peu fiable pour cette phrase">(l'acteur : ${ref.good}/${ref.words.length})</span>` : "";
    return `<div class="cacc"><b>Accent</b> : ${me.good} mot${me.good > 1 ? "s" : ""} sur ${me.words.length} au bon ton${refTxt}
      <ul>${me.words.map((w) => `<li class="${w.issues.length ? "bad" : "ok"}">${w.issues.length ? "⚠" : "✓"} ${esc(w.word)} ${w.circled}${w.issues.length ? " : " + esc(w.issues.join(", ")) : ""}</li>`).join("")}</ul></div>`;
  }

  // Les deux courbes d'intonation, en demi-tons autour de la note moyenne de chaque voix
  function coachChart() {
    const W = 420, H = 120, pad = 8;
    const path = (c) => {
      if (!c) return "";
      let d = "", pen = false;
      for (const p of c.pts) {
        if (!p) { pen = false; continue; }
        const x = pad + p.x * (W - 2 * pad), y = H / 2 - Math.max(-9, Math.min(9, p.y)) * ((H / 2 - pad) / 9);
        d += (pen ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
        pen = true;
      }
      return d;
    };
    if (!coach.orig && !coach.mine) {
      const why = coach.origFail || (video && coach.start != null && !isNetflix ? "Clique sur « Original » pour voir la mélodie de la phrase, puis répète-la." : "Répète la phrase pour voir ta mélodie.");
      return `<div class="lg" style="margin-top:8px">${esc(why)}</div>`;
    }
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#334155" stroke-dasharray="3 4"/>
        <path d="${path(coach.orig)}" fill="none" stroke="#60a5fa" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="${path(coach.mine)}" fill="none" stroke="#f59e0b" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <div class="lg"><span><b style="background:#60a5fa"></b>Vidéo${coach.orig ? "" : " : " + esc(coach.origFail || "écoute l'original")}</span><span><b style="background:#f59e0b"></b>Toi${coach.mine ? "" : " : répète la phrase"}</span></div>`;
  }
  function coachRedrawChart() {
    const box = coachEl && coachEl.querySelector(".hint");
    if (!box) return;
    coachEl.querySelectorAll("svg, .lg").forEach((n) => n.remove());
    box.insertAdjacentHTML("beforebegin", coachChart());
  }

  // ---------- Original : rejouer le passage et mesurer sa mélodie (son capté à la sortie de la vidéo) ----------
  let origCap = null;
  function stopOrig() {
    const c = origCap;
    origCap = null;
    if (!c) return;
    clearInterval(c.timer);
    try { c.proc.onaudioprocess = null; } catch {}
    try { c.tracks.forEach((t) => t.stop()); } catch {}
    try { c.ctx && c.ctx.close(); } catch {}
    c.done();
  }

  function playOriginal() {
    return new Promise((resolve) => {
      stopOrig();
      if (!video || coach.start == null || isNetflix) return resolve(false);
      const start = coach.start, end = coach.end, wantCurve = !coach.orig, text = coach.text;
      const cap = { chunks: [], tracks: [], ctx: null, proc: null, timer: 0, done: () => resolve(true), rate: 48000 };
      origCap = cap;
      video.currentTime = Math.max(0, start - 0.05);
      if (wantCurve) {
        try {
          const st = (video.captureStream || video.mozCaptureStream).call(video);
          const tr = st.getAudioTracks();
          if (tr.length) {
            cap.tracks = st.getTracks();
            cap.ctx = new AudioContext();
            cap.rate = cap.ctx.sampleRate;
            const src = cap.ctx.createMediaStreamSource(new MediaStream([tr[0]]));
            cap.proc = cap.ctx.createScriptProcessor(4096, 1, 1);
            const mute = cap.ctx.createGain(); mute.gain.value = 0;
            src.connect(cap.proc); cap.proc.connect(mute); mute.connect(cap.ctx.destination);
            cap.proc.onaudioprocess = (e) => { if (!video.paused) cap.chunks.push(Float32Array.from(e.inputBuffer.getChannelData(0))); };
          } else coach.origFail = "courbe indisponible : pas de son capturable";
        } catch (e) {
          coach.origFail = "courbe de la vidéo indisponible sur ce site (vidéo protégée)";
        }
      }
      video.play().catch(() => {});
      const t0 = Date.now();
      cap.timer = setInterval(() => {
        if (origCap !== cap) return;
        if (video.currentTime >= end + 0.15 || Date.now() - t0 > (end - start + 4) * 1000) {
          video.pause();
          // derniers blocs audio encore en route
          setTimeout(() => {
            if (origCap !== cap) return;
            if (cap.chunks.length && coach.text === text) {
              const n = cap.chunks.reduce((a, x) => a + x.length, 0), pcm = new Float32Array(n);
              let o = 0;
              for (const x of cap.chunks) { pcm.set(x, o); o += x.length; }
              const c = KotobaPitch.curve(KotobaPitch.f0(pcm, cap.rate));
              if (c) { coach.orig = c; coach.origFail = ""; } else if (!coach.origFail) coach.origFail = "pas de voix détectée dans le passage";
              coachRedrawChart();
            }
            stopOrig();
          }, 250);
        }
      }, 40);
    });
  }

  // ---------- Micro ----------
  async function coachRecord() {
    if (coach.recording) { send({ type: "coachStop" }); return; }
    if (coach.busy) return;
    coach.busy = true;
    try {
      const chain = coachEl.querySelector('[data-a="chain"]');
      if (chain && chain.checked && !chain.disabled) {
        coachMsg("Écoute…");
        await playOriginal();
        if (!coach.open) return;
      }
      if (video && !video.paused) video.pause();
      const id = ++coach.recId;
      const maxSec = coach.end != null ? Math.ceil((coach.end - coach.start) * 2.2 + 3) : 12;
      coachMsg("Ouverture du micro…");
      const r = await send({ type: "coachStart", id, maxSec });
      if (id !== coach.recId) return;
      if (r.code === "micperm") {
        coachMsg(`Kotoba doit d'abord avoir le droit d'utiliser ton micro (une seule fois). <button data-a="micperm">Autoriser le micro</button>`);
        return;
      }
      if (r.error || !r.ok) { coachMsg(esc(r.error || "Impossible d'ouvrir le micro.")); return; }
      coach.recording = true;
      const b = coachEl.querySelector('[data-a="rec"]');
      b.className = "rec"; b.textContent = "⏹ J'ai fini";
      coachEl.querySelector(".cm").classList.add("on");
      coachMsg("À toi ! Répète la phrase (l'enregistrement s'arrête tout seul après un silence).");
    } finally { coach.busy = false; }
  }

  async function onCoachEvent(m) {
    if (!coach.open || m.id !== coach.recId) return;
    if (m.ev === "level") {
      const i = coachEl.querySelector(".cm i");
      if (i) { i.style.width = Math.round(m.level * 100) + "%"; i.style.background = m.speaking ? "#22c55e" : "#64748b"; }
      return;
    }
    if (m.ev === "stopped") {
      coach.recording = false;
      const b = coachEl.querySelector('[data-a="rec"]');
      if (b) { b.className = "primary"; b.textContent = "🎤 Répéter"; }
      coachEl.querySelector(".cm").classList.remove("on");
      coachMsg("Analyse…");
      return;
    }
    if (m.ev !== "result") return;
    coach.recording = false;
    const mb = coachEl.querySelector('[data-a="mine"]');
    if (mb) mb.disabled = !m.dur;
    coach.mine = m.pitch ? KotobaPitch.curve(m.pitch) : null;
    if (m.nothing || !m.text) {
      coachMsg(m.nothing ? "Je n'ai rien entendu. Vérifie que le bon micro est choisi dans Chrome, puis réessaie." : "Je n'ai pas compris de japonais. Parle un peu plus fort et articule, puis réessaie." + (m.note ? " (" + esc(m.note) + ")" : ""));
      coachRedrawChart();
      return;
    }
    const text = coach.text;
    const r = await send({ type: "analyze", text: m.text });
    if (coach.text !== text || !coach.lines) return;
    coach.heard = m.text;
    coach.engine = m.engine;
    coach.result = KotobaPitch.compare(coach.lines, r.lines || []);
    coach.score = Math.round(coach.result.score * 100);
    coachMsg(m.note ? esc(m.note) : "");
    coachEl.querySelectorAll(".ct .t").forEach((el) => el.classList.remove("ok", "part", "miss"));
    coachRenderResult();
    coachRedrawChart();
    send({ type: "stat", shadow: 1 });
  }

  async function onCoachClick(e) {
    const w = e.target.closest(".t[data-k]");
    if (w) return openFromEl(w);
    const ch = e.target.closest('[data-a="chain"]');
    if (ch) { saveSettings({ coachChain: ch.checked }); return; }
    const a = e.target.closest("button")?.dataset.a;
    if (!a) return;
    if (a === "x") closeCoach();
    else if (a === "orig") { if (!coach.recording) await playOriginal(); }
    else if (a === "rec") coachRecord();
    else if (a === "mine") send({ type: "coachPlay" });
    else if (a === "micperm") { send({ type: "openMicPerm" }); coachMsg("Une fenêtre s'est ouverte : autorise le micro, puis clique de nouveau sur « Répéter »."); }
    else if (a === "prev" || a === "next") {
      const i = coach.idx + (a === "next" ? 1 : -1);
      if (i < 0 || i >= coach.rows.length) return;
      if (coach.recording) send({ type: "coachCancel" });
      coach.recording = false; coach.recId++;
      stopOrig();
      coach.idx = i;
      coach.result = null;
      const row = coach.rows[i];
      if (video && !isNetflix) { video.currentTime = Math.max(0, row.start); video.pause(); }
      await coachSetTarget(row, analyzed.get(row.text));
    }
  }

  // ---------- Bibliothèque : « Quoi regarder ensuite » ----------
  // Dès que les sous-titres complets d'une vidéo sont connus (fichier ou piste), on l'enregistre avec son vocabulaire,
  // et on annonce au début la part des mots que l'on devrait comprendre.
  let libId = "", libKeyDone = "", libBusy = false, libWatchedSent = "", libBanTimer = null;
  function libCanon() {
    try {
      const u = new URL(location.href);
      for (const p of ["t", "start", "time_continue", "si", "pp", "feature"]) u.searchParams.delete(p);
      u.hash = "";
      return u.toString();
    } catch { return location.href; }
  }
  function libCoverage(counts) {
    let total = 0, known = 0;
    const unk = [];
    for (const [l, c] of Object.entries(counts)) {
      total += c;
      const s = status(l);
      if (s === "known" || s === "ignored") known += c; else unk.push(c);
    }
    unk.sort((a, b) => b - a);
    let need = 0, acc = known;
    for (const c of unk) { if (!total || acc / total >= 0.9) break; acc += c; need++; }
    return { pct: total ? known / total : 0, unknown: unk.length, need };
  }
  async function libTick() {
    if (libBusy || !video) return;
    const { key, rows } = sourceRows();
    if (key === "hist" || rows.length < 5) return;
    const id = fileCues ? "file:" + fileName : "page:" + libCanon();
    if (id === libId) {
      // vidéo regardée aux trois quarts : marquée « vue »
      if (libKeyDone && libWatchedSent !== id && video.duration && isFinite(video.duration) && video.currentTime > video.duration * 0.75) {
        libWatchedSent = id;
        send({ type: "libUpdate", key: libKeyDone, patch: { watched: true } });
      }
      return;
    }
    libBusy = true;
    try {
      libId = id; libKeyDone = "";
      await analyzeRows(rows);
      const byText = new Map();
      for (const r of rows) { const t = r.text.replace(/\n/g, " "); if (!byText.has(t) && byText.size < 3000) byText.set(t, analyzed.get(r.text) || []); }
      const texts = [...byText.keys()];
      const counts = {}, ex = {};
      texts.forEach((t, i) => {
        for (const line of byText.get(t)) for (const tk of line) {
          if (tk.kind !== "word" || !tk.base) continue;
          counts[tk.base] = (counts[tk.base] || 0) + 1;
          if (ex[tk.base] === undefined) ex[tk.base] = i;
        }
      });
      if (!Object.keys(counts).length || libId !== id) return;
      const title = fileCues ? fileName.replace(/\.(srt|vtt|ass|ssa|txt)$/i, "") : (document.title || location.hostname).replace(/\s*[-|–]\s*(YouTube|Netflix|Crunchyroll|Prime Video|Disney\+)\s*$/i, "").trim();
      const entry = { id, title, source: fileCues ? "file" : "track", url: libCanon(), lines: texts, counts, ex, duration: video.duration && isFinite(video.duration) ? Math.round(video.duration) : 0 };
      const r = await send({ type: "libSave", entry });
      if (libId !== id || !r || !r.keys) return;
      libKeyDone = r.keys[0];
      if (video.currentTime < 90) libBanner(libCoverage(counts));
    } finally { libBusy = false; }
  }
  function libBanner(c) {
    if (!root) return;
    const el = root.querySelector(".libban");
    const pct = Math.round(c.pct * 100);
    const col = pct >= 95 ? "#93c5fd" : pct >= 88 ? "#86efac" : pct >= 80 ? "#fcd34d" : "#fca5a5";
    const say = pct >= 95 ? "facile" : pct >= 88 ? "à ta portée" : pct >= 80 ? "un bon défi" : "difficile pour l'instant";
    el.innerHTML = `<span>📊 Avant de regarder : tu devrais comprendre</span><b class="p" style="color:${col}">${pct} %</b><span>des mots (${say}) · ${c.unknown} mot${c.unknown > 1 ? "s" : ""} nouveau${c.unknown > 1 ? "x" : ""}</span>
      ${c.need ? `<button class="primary" data-a="prep">Préparer les ${c.need} mots clés</button>` : ""}<button data-a="x" title="Fermer">✕</button>`;
    el.classList.add("show");
    const r = video.getBoundingClientRect();
    el.style.left = Math.max(8, r.left + 16) + "px";
    el.style.top = Math.max(8, r.top + 16) + "px";
    el.onclick = (e) => {
      const a = e.target.closest("button")?.dataset.a;
      if (a === "prep") { if (video && !video.paused) video.pause(); send({ type: "openReview", hash: "regarder/" + libKeyDone }); }
      if (a) el.classList.remove("show");
    };
    clearTimeout(libBanTimer);
    libBanTimer = setTimeout(() => el.classList.remove("show"), 15000);
  }

  // ---------- Raccourcis ----------
  window.addEventListener("keydown", (e) => {
    if (!alive() || !settings.enabled) return;
    if (e.key === "Escape" && (popCtx || selOpen || coach.open)) { if (popCtx) hidePopup(); else if (selOpen) closeSel(); else closeCoach(); return; }
    // Maj+O (rōmaji) marche aussi sans vidéo quand le panneau de traduction est ouvert
    if (!video && !(selOpen && e.code === "KeyO")) return;
    if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    const tg = e.target;
    if (tg && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName))) return;
    const k = e.code;
    if (k === "KeyR") replay();
    else if (k === "KeyS") toggleCoach();
    else if (k === "KeyF") { saveSettings({ furigana: !settings.furigana }); applyStyle(); rerender(); }
    else if (k === "KeyL") { saveSettings({ sidebar: !settings.sidebar }); toggleSidebar(settings.sidebar); }
    else if (k === "KeyT") cycleMode();
    else if (k === "KeyO") toggleRomaji();
    else if (k === "KeyH") { hidden = !hidden; applyStyle(); hideNative(!!(domSel || domEl || fileCues)); toast(hidden ? "Kotoba masqué (Maj+H)" : "Kotoba affiché"); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  // ---------- Messages de la fenêtre de l'extension ----------
  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (!alive()) return false;
    if (msg.type === "coachEvent") { onCoachEvent(msg); return false; }
    if (msg.type === "liveState") {
      if (!video) return false;
      if (msg.note) { toast(msg.note); return false; } // message d'information : la transcription continue
      liveOn = msg.on;
      heldSub = null;
      if (liveOn) { hideNative(false); if (!msg.error) toast("Transcription automatique activée 🎙"); resetList(); }
      else { setLine("", null, null, ""); toast("Transcription automatique arrêtée"); }
      if (msg.error) toast(msg.error);
      return false;
    }
    if (msg.type === "liveSub") {
      if (!video || fileCues) return false;
      liveOn = true;
      clearTimeout(liveClear);
      // Début approximatif de la phrase (la reconnaissance a ~1 s de retard), pour « Rejouer »
      if (msg.ago != null) liveUttStart = Math.max(0, video.currentTime - msg.ago - 0.4); // Whisper : début exact de la phrase
      else if (liveUttStart == null) liveUttStart = Math.max(0, video.currentTime - (msg.final ? 3 : 1.2));
      const startAt = liveUttStart;
      if (msg.final) liveUttStart = null;
      if (readingLine()) {
        // phrase finie : gardée dans la liste ; la dernière reçue s'affichera quand la souris s'en ira
        if (msg.final) addHistory(msg.text, startAt);
        heldSub = { ...msg, startAt };
        return false;
      }
      heldSub = null;
      showLive(msg, startAt);
      return false;
    }
    if (!video) return false;
    if (msg.type === "loadSubs") reply({ ok: loadSubtitleFile(msg.text, msg.name) });
    else if (msg.type === "clearSubs") { fileCues = null; setLine("", null, null, ""); resetList(); reply({ ok: true }); }
    return false;
  });

  function showLive(msg, startAt, inHistory) {
    // Phrase très longue (pas de pause) : on n'affiche que la fin pour suivre la parole
    let shown = msg.text;
    const max = msg.final ? 90 : 60;
    if (shown.length > max) {
      shown = shown.slice(-max);
      const sp = shown.search(/[\s、。！？]/);
      if (sp > 0 && sp < 15) shown = shown.slice(sp + 1);
      shown = "…" + shown.trim();
    }
    setLine(shown, startAt, null, msg.final ? (msg.engine === "whisper" ? "Transcription Whisper" : "Transcription automatique") : "Transcription automatique (en cours)", { interim: !msg.final, noHist: inHistory || shown !== msg.text });
    if (!inHistory && msg.final && msg.text !== shown) addHistory(msg.text, startAt);
    expireLive(msg.final ? 5000 : 8000);
  }

  // Lu par la fenêtre de l'extension pour le diagnostic
  window.__kotobaStatus = () => ({
    rm: rmEl ? rmEl.textContent : "",
    pitchPop: popEl && popCtx ? ((popEl.querySelector('.pal') || {}).textContent || '') : '',
    coachPitch: coachEl ? [...coachEl.querySelectorAll('.cpa small')].map((x) => x.textContent) : [],
    popRom: popEl && popCtx ? ((popEl.querySelector(".rom") || {}).textContent || "") : "",
    coach: { accent: coach.accent ? { good: coach.accent.good, n: (coach.accent.words || []).length, unreliable: !!coach.accent.unreliable, issues: (coach.accent.words || []).flatMap((w) => w.issues) } : null, open: coach.open, text: coach.text, score: coach.score, heard: coach.heard, engine: coach.engine, orig: !!coach.orig, mine: !!coach.mine, msg: coachEl ? ((coachEl.querySelector('.msg') || {}).textContent || '') : '', rec: coach.recording, idx: coach.idx, rows: coach.rows.length, btn: coachEl && coach.open ? Object.fromEntries([...coachEl.querySelectorAll('button[data-a], input[data-a]')].map((b) => { const r = b.getBoundingClientRect(); return [b.dataset.a, { x: r.left + r.width / 2, y: r.top + r.height / 2, dis: b.disabled, on: b.checked }]; })) : {} },
    lib: { id: libId, key: libKeyDone, ban: !!(root && root.querySelector('.libban.show')), banText: root ? ((root.querySelector('.libban') || {}).textContent || '') : '' },
    ui: (() => { const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height }; }; return { word: r(lineEl && lineEl.querySelector('.t[data-k]')), bar: r(barEl), romaji: r(barEl && barEl.querySelector('[data-a="romaji"]')) }; })(),
    sel: { open: selOpen, text: selText, sr: selEl ? (selEl.querySelector('.sr') || {}).textContent || '' : '', tr: selEl ? (selEl.querySelector('.tr') || {}).textContent || '' : '', sx: selEl ? (selEl.querySelector('.sx') || {}).textContent || '' : '',
      w: (() => { const w = selEl && selEl.querySelector('.t[data-k]'); if (!w) return null; const r = w.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, t: w.textContent }; })() },
    pop: popEl && popEl.classList.contains("show") && popCtx ? popCtx.token.text : "",
    video: !!video,
    playing: !!video && !video.paused,
    live: liveOn,
    source: fileCues ? "Fichier : " + fileName : liveOn ? "Transcription automatique" : track ? "Piste de la vidéo" : domSel ? "Sous-titres du site" : domEl ? "Sous-titres du site (détectés)" : "",
    nativeText: domSel ? [...document.querySelectorAll(domSel)].map(textOf).join(" ").slice(0, 80) : "",
    text: current.text.slice(0, 80),
    analyzed: !!current.lines,
    host: location.hostname,
    enabled: settings.enabled,
  });

  // ---------- Boucle principale ----------
  let lastSrc = "", lastFlush = Date.now();
  const loop = setInterval(() => {
    if (!alive()) {
      clearInterval(loop); clearInterval(tick);
      observer.disconnect();
      if (host) host.remove();
      if (nativeStyle) nativeStyle.remove();
      if (pageStyle) pageStyle.remove();
      return;
    }
    const v = findVideo();
    if (v !== video) {
      video = v;
      if (v) {
        ensureUI();
        observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
        if (settings.sidebar) toggleSidebar(true);
      } else {
        observer.disconnect();
        if (sideEl) sideEl.classList.remove("show");
      }
      if (host) place();
    }
    if (!video || !settings.enabled) { if (host && !settings.enabled) applyStyle(); return; }
    const src = video.currentSrc || video.src || location.href;
    if (src !== lastSrc) { lastSrc = src; seen.clear(); history = []; resetList(); }
    attachTrack(video);
    place();
    if (barEl) { const yb = barEl.querySelector('[data-a="ytadd"]'), show = /(^|\.)youtube\.com$/.test(location.hostname) && /^\/(watch|shorts\/)/.test(location.pathname); const d = show ? "" : "none"; if (yb.style.display !== d) yb.style.display = d; }
    if (!fileCues && !track && !liveOn && (domSel || domEl)) processDom();
    if (settings.sidebar) {
      // la piste de la vidéo peut se charger après coup
      if (listKey === "hist" && track && trackCues().length) resetList();
      highlightRow(false);
    }
    libTick();
    if (heldSub && !readingLine()) { const h = heldSub; heldSub = null; showLive(h, h.startAt, h.final); }
    // temps passé à regarder avec des sous-titres japonais
    if (!video.paused && sourceName) stat.watch += 0.4;
    if (Date.now() - lastFlush > 30000) { lastFlush = Date.now(); flushStats(); }
  }, 400);
  const tick = setInterval(fileTick, 80);
  document.addEventListener("fullscreenchange", () => setTimeout(place, 50));
  addEventListener("resize", () => place());
})();
