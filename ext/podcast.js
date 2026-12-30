// Page « Podcasts » : un lien d'épisode -> le son (flux public du podcast), sa transcription complète, et le texte qui suit la lecture.
(() => {
  const P = KotobaPodcast, J = KotobaPodJob, R = window.__kotobaReader;
  const $ = (id) => document.getElementById(id);
  const audio = $("audio");
  const send = (m) => chrome.runtime.sendMessage(m).catch((e) => ({ error: String(e.message || e) }));
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  let ep = null;          // épisode ouvert : { id, title, show, cover, link, audio, dur, lines, upTo, done, source, added }
  let blob = null;        // son de l'épisode
  let analyses = [];      // analyse (mots) de chaque phrase
  let job = null;         // transcription en cours : { stop }
  let gen = 0;            // chaque ouverture annule la précédente
  let now = -1, userScroll = false, paused = false;
  let host = null;        // Whisper local
  let sp = null;          // mode en direct : { tabId, listening, samples, ... } (le son vient du lecteur web Spotify)

  const say = (text, err) => { $("msg").textContent = text || ""; $("msg").className = err ? "err" : "muted"; };

  // ---------- Du lien à l'épisode ----------
  class UserError extends Error {}
  async function get(url, what) {
    let res;
    try { res = await fetch(url, { signal: AbortSignal.timeout(30000) }); } catch { throw new UserError(`Impossible de joindre ${what} (Internet ?).`); }
    if (!res.ok) throw new UserError(`${what} a répondu « erreur ${res.status} ».`);
    return res;
  }
  const getJSON = async (url) => (await get(url, "l'annuaire de podcasts d'Apple")).json();
  async function getFeed(url) {
    const f = P.parseFeed(await (await get(url, "le flux du podcast")).text(), DOMParser);
    if (!f || !f.items.length) throw new UserError("Cette adresse n'est pas un flux de podcast.");
    return f;
  }
  const fromItem = (it, feedUrl, feed, link) => ({
    id: P.episodeId(feedUrl, it.guid), title: it.title, show: feed.title, cover: it.cover || "", link: link || feedUrl,
    audio: it.audio, dur: it.dur, texts: it.texts, lang: feed.lang,
  });

  async function fromSpotify(link) {
    const info = P.parseEmbed(await (await get("https://open.spotify.com/embed/episode/" + link.id, "Spotify")).text(), link.id);
    if (!info) throw new UserError("Spotify ne donne pas les informations de cet épisode (lien privé, ou page modifiée).");
    say(`Épisode : « ${info.title} » (${info.show}). Recherche du flux public…`);
    const search = async (country) => (await getJSON("https://itunes.apple.com/search?media=podcast&entity=podcast&limit=15" + country + "&term=" + encodeURIComponent(info.show))).results;
    let shows = P.rankShows(await search("&country=jp"), info.show);
    if (!shows.length) shows = P.rankShows(await search(""), info.show);
    for (const s of shows) {
      let feed;
      try { feed = await getFeed(s.feed); } catch { continue; }
      const hit = P.matchEpisode(feed.items, info);
      if (hit) return Object.assign(fromItem(hit.item, s.feed, feed, link.url), { cover: info.cover || hit.item.cover });
    }
    throw new UserError(`« ${info.title} » est introuvable dans les flux publics : c'est sans doute une exclusivité Spotify. Lance-le sur open.spotify.com dans Chrome, puis icône Kotoba → « 🎧 Transcrire Spotify en direct ». Si tu as le fichier audio, tu peux aussi l'ouvrir avec « 📁 Fichier audio ».`);
  }

  async function resolve(text) {
    const link = P.parseLink(text);
    if (!link) throw new UserError("Je ne reconnais pas ce lien.");
    if (link.kind === "short") {
      const res = await get(link.url, "Spotify");
      const found = P.parseLink(res.url) || P.parseLink(((await res.text()).match(/https:\/\/open\.spotify\.com\/episode\/\w{22}/) || [])[0]);
      if (!found || found.kind === "short") throw new UserError("Lien court illisible : copie le lien complet de l'épisode.");
      return resolve(found.url);
    }
    if (link.kind === "episode") return { episode: await fromSpotify(link), t: link.t };
    if (link.kind === "show") throw new UserError("C'est le lien d'une émission : ouvre un épisode, puis « Partager → Copier le lien de l'épisode ».");
    if (["track", "album", "playlist", "artist"].includes(link.kind)) throw new UserError("Ce n'est pas un épisode de podcast. Les chansons ne sont pas prises en charge.");
    if (link.kind === "audio") {
      const name = decodeURIComponent(new URL(link.url).pathname.split("/").pop());
      return { episode: { id: "url:" + link.url, title: name, show: "Fichier en ligne", cover: "", link: link.url, audio: link.url } };
    }
    if (link.kind === "apple") {
      const r = (await getJSON(`https://itunes.apple.com/lookup?id=${link.id}&entity=podcastEpisode&limit=200${link.country ? "&country=" + link.country : ""}`)).results || [];
      const show = r.find((x) => x.feedUrl);
      if (!show) throw new UserError("Podcast introuvable chez Apple.");
      const feed = await getFeed(show.feedUrl);
      const one = link.ep && r.find((x) => String(x.trackId) === link.ep);
      const it = one && (feed.items.find((i) => i.guid === one.episodeGuid) || P.matchEpisode(feed.items, { title: one.trackName, dur: (one.trackTimeMillis || 0) / 1000, date: Date.parse(one.releaseDate) || 0 })?.item);
      return it ? { episode: fromItem(it, show.feedUrl, feed, link.url) } : { choose: { feed, url: show.feedUrl } };
    }
    const feed = await getFeed(link.url);
    return { choose: { feed, url: link.url } };
  }

  // ---------- Stockage : textes dans l'extension, son dans le cache du navigateur ----------
  const audioKey = (id) => "https://kotoba.invalid/pod/" + encodeURIComponent(id);
  async function save() {
    if (!ep) return;
    const { podIndex } = await chrome.storage.local.get("podIndex");
    const index = [ep.id, ...(podIndex || []).filter((x) => x !== ep.id)];
    await chrome.storage.local.set({ ["ep|" + ep.id]: ep, podIndex: index });
  }
  async function cachedAudio(id) {
    const hit = await (await caches.open("kotoba-podcast")).match(audioKey(id));
    return hit ? hit.blob() : null;
  }
  async function keepAudio(id, b) {
    try {
      const c = await caches.open("kotoba-podcast");
      await c.put(audioKey(id), new Response(b));
      const keys = await c.keys(); // les cinq derniers seulement : un épisode pèse lourd
      for (const k of keys.slice(0, Math.max(0, keys.length - 5))) await c.delete(k);
    } catch {}
  }
  async function download(url, my) {
    const res = await fetch(url).catch(() => null);
    if (!res || !res.ok) throw new UserError("Le son n'a pas pu être téléchargé" + (res ? ` (erreur ${res.status}).` : " (Internet ?)."));
    const total = +res.headers.get("content-length") || 0, reader = res.body.getReader(), chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (my !== gen) { reader.cancel(); return null; }
      chunks.push(value); got += value.length;
      say(`Téléchargement du son… ${(got / 1e6).toFixed(0)} Mo` + (total ? ` sur ${(total / 1e6).toFixed(0)}` : ""));
    }
    return new Blob(chunks, { type: res.headers.get("content-type") || "audio/mpeg" });
  }

  // ---------- Affichage ----------
  function lineHTML(i) {
    const l = ep.lines[i], a = analyses[i];
    return `<button class="tm" title="Écouter à partir d'ici">${P.fmtTime(l.start)}</button><div class="tx">${a ? R.tokens(a, "p" + i) : esc(l.text)}</div><button class="frb" title="Traduire la phrase">FR</button><div class="fr">${esc(l.fr || "")}</div>`;
  }
  async function addLines(from) {
    const my = gen, box = $("lines");
    for (let i = from; i < ep.lines.length; i++) {
      const d = document.createElement("div");
      d.className = "ln"; d.dataset.i = i; d.innerHTML = lineHTML(i);
      box.appendChild(d);
    }
    for (let i = from; i < ep.lines.length; i += 40) {
      const texts = ep.lines.slice(i, i + 40).map((l) => l.text);
      const r = await send({ type: "analyzeMany", texts });
      if (my !== gen || !r.items) return;
      r.items.forEach((a, k) => { analyses[i + k] = a; const d = box.children[i + k]; if (d) d.innerHTML = lineHTML(i + k); });
    }
  }
  function rerender() {
    if (!ep) return;
    [...$("lines").children].forEach((d, i) => (d.innerHTML = lineHTML(i)));
    chrome.storage.local.get("settings").then(({ settings }) => document.body.classList.toggle("nocolor", settings?.colorNew === false));
  }
  function highlight(force) {
    if (!ep) return;
    const i = P.lineAt(ep.lines, ep.direct ? spPos() : audio.currentTime);
    if (i === now && !force) return;
    $("lines").children[now]?.classList.remove("now");
    now = i;
    const d = $("lines").children[i];
    if (!d) return;
    d.classList.add("now");
    if (!userScroll) d.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  const seek = (t) => { audio.currentTime = Math.max(0, t); userScroll = false; $("follow").hidden = true; setTimeout(() => highlight(true), 30); };
  const playFrom = (i) => { if (ep.lines[i]) { seek(ep.lines[i].start - 0.05); audio.play().catch(() => {}); } };

  function progress() {
    const total = ep.dur || audio.duration || 0;
    $("bar").value = ep.done ? 1 : total ? Math.min(1, ep.upTo / total) : 0;
    $("prog").textContent = ep.done ? (ep.source === "flux" ? "Texte fourni par le podcast" : "Transcription complète") : `${P.fmtTime(ep.upTo)} / ${P.fmtTime(total)}`;
    $("go").textContent = job ? "⏸ Arrêter" : ep.done ? "↻ Retranscrire avec Whisper" : ep.upTo ? "▶ Reprendre la transcription" : "▶ Transcrire";
  }

  // ---------- Transcription ----------
  async function engines() {
    const [L, W, { settings }] = await Promise.all([kGetLocal(), kGetWhisper(), chrome.storage.local.get("settings")]);
    const list = [];
    if (L.ready && L.ready === L.model + "|" + L.quality) list.push({ id: "local", label: "Whisper sur ta carte graphique (gratuit)", cfg: L });
    if (W.key) list.push({ id: "api", label: "Whisper en ligne (ta clé API, payant)", cfg: W });
    if (settings?.transcribeEngine === "whisper") list.sort((a) => (a.id === "api" ? -1 : 1));
    return list;
  }
  async function fillEngines() {
    const list = await engines(), sel = $("engine"), before = sel.value;
    sel.innerHTML = list.map((e) => `<option value="${e.id}">${e.label}</option>`).join("");
    if (list.some((e) => e.id === before)) sel.value = before;
    sel.hidden = !list.length;
    return list;
  }
  async function makeAsr() {
    const e = (await engines()).find((x) => x.id === $("engine").value);
    if (!e) throw new UserError("Pour transcrire, il faut d'abord Whisper : clique sur l'icône Kotoba et télécharge le modèle local (gratuit, sur ta carte graphique) ou ajoute ta clé API.");
    if (e.id === "api") return J.apiAsr(e.cfg, "ja");
    host = host || new KotobaWhisper.LocalHost();
    host.onProgress = (p) => say(`Chargement du modèle Whisper… ${p.total ? Math.round((100 * p.loaded) / p.total) + " %" : ""}`);
    say("Chargement du modèle Whisper sur la carte graphique…");
    try { await host.load(e.cfg); } catch (err) { throw new UserError("Whisper local : " + KotobaWhisper.LocalWhisperClient.explain(err)); }
    return J.localAsr(host, "ja");
  }
  async function transcribe() {
    if (job) { job.stop = true; job = null; progress(); return; }
    if (!ep || !blob) return;
    const my = gen, mine = { stop: false };
    job = mine;
    let audioFile;
    try {
      const asr = await makeAsr();
      if (mine.stop || my !== gen) return;
      const M = await import("./lib/mediabunny.min.mjs");
      audioFile = await J.openAudio(blob, M);
      let denoiser = null;
      try { denoiser = (await (await import("./lib/rnnoise.js")).Rnnoise.load()).createDenoiseState(); } catch {}
      if (ep.done) Object.assign(ep, { lines: [], upTo: 0, done: false, source: "whisper" }), (analyses = []), ($("lines").innerHTML = ""), (now = -1);
      ep.source = "whisper";
      say("Transcription en cours : tu peux déjà écouter et lire le début.");
      progress();
      const t = new J.EpisodeTranscriber({
        source: audioFile.samples(ep.upTo), startAt: ep.upTo, asr, denoiser, stop: () => mine.stop || my !== gen,
        onLines: (lines, upTo) => {
          if (my !== gen || mine.stop) return;
          const from = ep.lines.length;
          ep.lines.push(...lines.filter((l) => !from || l.start >= ep.lines[from - 1].start));
          ep.upTo = upTo;
          progress();
          if (ep.lines.length > from) { addLines(from).then(() => highlight(true)); save(); }
        },
      });
      const end = await t.run();
      if (my !== gen) return;
      if (end === "done") { ep.done = true; say(ep.lines.length ? "" : "Aucune parole trouvée dans ce son."); }
      else say("Transcription arrêtée : le texte déjà obtenu est gardé.");
      await save();
    } catch (e) {
      if (my === gen) { say(e instanceof UserError || e instanceof J.ApiError ? e.message.replace(/^./, (c) => c.toUpperCase()) : "Transcription interrompue : " + String(e.message || e), true); await save(); }
    } finally {
      audioFile?.close();
      if (job === mine) job = null;
      if (my === gen) progress();
      host?.idleStop(60000);
    }
  }

  // ---------- Ouvrir un épisode ----------
  function reset() {
    gen++;
    if (job) job.stop = true;
    job = null; ep = null; blob = null; analyses = []; now = -1; userScroll = false;
    R.hide();
    spClose();
    audio.pause(); if (audio.src) URL.revokeObjectURL(audio.src); audio.removeAttribute("src");
    $("lines").innerHTML = ""; $("list").innerHTML = "";
    for (const id of ["ep", "status", "player", "follow", "direct"]) $(id).hidden = true;
    $("interim").textContent = "";
    say("");
    return gen;
  }
  async function show(episode, my, file, t) {
    const saved = (await chrome.storage.local.get("ep|" + episode.id))["ep|" + episode.id];
    const data = saved || Object.assign({ lines: [], upTo: 0, done: false, source: "", added: Date.now() }, episode);
    let b = file || (await cachedAudio(data.id));
    if (my !== gen) return;
    if (!b) {
      b = await download(episode.audio || data.audio, my);
      if (!b) return;
      // son re-téléchargé : les publicités insérées ont pu changer, les horaires enregistrés ne sont plus sûrs
      if (saved && saved.bytes && Math.abs(saved.bytes - b.size) > 50000) Object.assign(data, { lines: [], upTo: 0, done: false });
    }
    ep = data; blob = b; ep.bytes = b.size;
    keepAudio(ep.id, b);
    audio.src = URL.createObjectURL(b);
    audio.playbackRate = +$("rate").value;
    if (t) audio.addEventListener("loadedmetadata", () => (audio.currentTime = t), { once: true });
    document.title = ep.title + " – Kotoba";
    $("ep").innerHTML = `${ep.cover ? `<img src="${esc(ep.cover)}" alt="">` : ""}<div><b>${esc(ep.title)}</b><span class="muted">${esc(ep.show)}</span></div>`;
    for (const id of ["ep", "status", "player"]) $(id).hidden = false;
    say("");
    await fillEngines();
    // le podcast fournit parfois lui-même son texte : inutile de transcrire
    const tr = !ep.lines.length && P.pickTranscript(episode.texts, episode.lang);
    if (tr) {
      try {
        const cues = P.parseTranscript(await (await get(tr.url, "le texte du podcast")).text(), tr.kind);
        if (cues.length && P.JP.test(cues.map((c) => c.text).join(""))) Object.assign(ep, { lines: P.buildLines(cues, null), done: true, source: "flux" });
      } catch {}
      if (my !== gen) return;
    }
    progress();
    addLines(0).then(() => highlight(true));
    await save();
    if (!ep.lines.length) transcribe();
  }

  async function open(text) {
    const my = reset();
    say("Recherche de l'épisode…");
    try {
      // épisode déjà ouvert avec ce lien : tout est sur l'ordinateur
      const link = P.parseLink(text);
      const known = (await saved()).find((e) => e.link === link?.url && e.lines.length);
      if (known) return await (known.direct ? openDirect(known) : show(known, my, null, link.t));
      const r = await resolve(text);
      if (my !== gen) return;
      if (r.episode) return await show(r.episode, my, null, r.t);
      say("Choisis un épisode :");
      for (const it of r.choose.feed.items.slice(0, 60))
        item(it.title, [it.date ? new Date(it.date).toLocaleDateString("fr-FR") : "", it.dur ? P.fmtTime(it.dur) : ""].filter(Boolean).join(" · "), () => {
          const g = reset();
          show(fromItem(it, r.choose.url, r.choose.feed), g).catch((e) => fail(e, g));
        });
    } catch (e) { fail(e, my); }
  }
  const fail = (e, my) => { if (my === gen) say(e instanceof UserError ? e.message : "Erreur : " + String(e.message || e), true); };
  async function openFile(f) {
    const my = reset();
    show({ id: `file:${f.name}:${f.size}`, title: f.name, show: "Fichier de l'ordinateur", cover: "", link: "" }, my, f).catch((e) => fail(e, my));
  }

  // ---------- Épisodes déjà ouverts ----------
  async function saved() {
    const { podIndex } = await chrome.storage.local.get("podIndex");
    const d = await chrome.storage.local.get((podIndex || []).map((id) => "ep|" + id));
    return (podIndex || []).map((id) => d["ep|" + id]).filter(Boolean);
  }
  function item(title, sub, onOpen, onDelete) {
    const d = document.createElement("div");
    d.className = "item";
    d.innerHTML = `<div><b>${esc(title)}</b><small>${esc(sub)}</small></div>${onDelete ? '<button title="Supprimer">✕</button>' : ""}`;
    d.onclick = (e) => (e.target.closest("button") ? (d.remove(), onDelete()) : onOpen());
    $("list").appendChild(d);
  }
  async function history() {
    for (const e of await saved())
      item(e.title, `${e.show} · ${e.direct ? `Spotify en direct, ${e.lines.length} phrases` : e.done ? "texte complet" : "transcrit jusqu'à " + P.fmtTime(e.upTo)}`, () => {
        if (e.direct) return openDirect(e);
        const my = reset();
        show(e, my).catch((x) => fail(x, my));
      }, async () => {
        const { podIndex } = await chrome.storage.local.get("podIndex");
        await chrome.storage.local.set({ podIndex: (podIndex || []).filter((x) => x !== e.id) });
        await chrome.storage.local.remove("ep|" + e.id);
        (await caches.open("kotoba-podcast")).delete(audioKey(e.id));
      });
  }

  // ---------- Commandes ----------
  R.attach({
    ctx: (el) => { const l = ep.lines[+el.closest(".ln").dataset.i]; return { sentence: l.text, start: l.start, url: ep.link || location.href, title: ep.title }; },
    pause: () => {
      if (ep?.direct) { if (sp?.playing) { paused = true; spClick("playpause"); } }
      else if (!audio.paused) { audio.pause(); paused = true; }
    },
    resume: () => {
      if (paused) ep?.direct ? spClick("playpause") : audio.play().catch(() => {});
      paused = false;
    },
    rerender,
  });
  $("lines").addEventListener("mouseover", R.over);
  $("lines").addEventListener("mouseout", (e) => { if (e.target.closest(".t[data-k]")) R.leave(); });
  $("lines").addEventListener("click", async (e) => {
    const d = e.target.closest(".ln");
    if (!d) return;
    const i = +d.dataset.i, l = ep.lines[i];
    if (e.target.closest(".t[data-k]")) return R.click(e);
    if (e.target.closest(".frb")) {
      const box = d.querySelector(".fr");
      box.textContent = "Traduction…";
      const r = await send({ type: "translate", text: l.text });
      if (r.text) { l.fr = r.text; save(); }
      box.textContent = r.text || "Traduction indisponible.";
      return;
    }
    if (!ep.direct && e.target.closest(".tm, .tx") && !String(getSelection())) playFrom(i);
  });
  $("open").onclick = () => $("link").value.trim() && open($("link").value);
  $("link").addEventListener("keydown", (e) => { if (e.key === "Enter") $("open").click(); });
  $("pick").onclick = () => $("file").click();
  $("file").onchange = () => { const f = $("file").files[0]; if (f) openFile(f); $("file").value = ""; };
  $("go").onclick = transcribe;
  $("back").onclick = () => seek(audio.currentTime - 5);
  $("fwd").onclick = () => seek(audio.currentTime + 5);
  // « précédente » : revient au début de la phrase en cours, puis à celle d'avant
  $("prev").onclick = () => ep && playFrom(Math.max(0, now >= 0 && audio.currentTime - ep.lines[now].start < 1.2 ? now - 1 : now));
  $("next").onclick = () => ep && playFrom(now + 1);
  $("rate").onchange = () => (audio.playbackRate = +$("rate").value);
  $("follow").onclick = () => { userScroll = false; $("follow").hidden = true; highlight(true); };
  const scrolled = () => { if (ep && (ep.direct ? sp?.playing : !audio.paused)) { userScroll = true; $("follow").hidden = false; } };
  addEventListener("wheel", scrolled, { passive: true });
  addEventListener("touchmove", scrolled, { passive: true });
  audio.addEventListener("timeupdate", () => highlight());
  audio.addEventListener("seeked", () => highlight(true));
  setInterval(() => { if (!audio.paused) highlight(); }, 100);
  addEventListener("keydown", (e) => {
    if (!ep || e.target.closest("input, select, audio, button") || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (ep.direct) {
      const d = { " ": "playpause", ArrowLeft: "seek-back-15", ArrowRight: "seek-forward-15" }[e.key];
      if (d && sp) { e.preventDefault(); spClick(d); }
      return;
    }
    const act = { " ": () => (audio.paused ? audio.play() : audio.pause()), ArrowLeft: () => $("back").click(), ArrowRight: () => $("fwd").click(), ArrowUp: () => $("prev").click(), ArrowDown: () => $("next").click() }[e.key];
    if (act) { e.preventDefault(); act(); }
  });
  chrome.storage.onChanged.addListener((ch) => { if (ch.whisper || ch.whisperLocal) fillEngines(); });
  addEventListener("beforeunload", () => host?.terminate());

  // ---------- Mode en direct : le son vient du lecteur web Spotify ----------
  // La transcription (lancée depuis l'icône Kotoba) écoute l'onglet ; ici on lit la position du lecteur
  // pour dater chaque phrase. Seul le texte est gardé. À la réécoute, le texte est déjà là et suit la lecture.

  // exécuté dans la page de Spotify : ce que joue le lecteur et où il en est
  function readPlayer() {
    const q = (s) => document.querySelector(s);
    const secs = (s) => /\d:\d\d/.test(s || "") ? s.replace(/[^\d:]/g, "").split(":").reduce((a, x) => a * 60 + +x, 0) : null;
    const md = navigator.mediaSession && navigator.mediaSession.metadata;
    const a = q('[data-testid="now-playing-widget"] a[href*="/episode/"], a[data-testid="context-item-link"][href*="/episode/"]');
    const btn = q('[data-testid="control-button-playpause"]');
    const state = navigator.mediaSession && navigator.mediaSession.playbackState;
    return {
      pos: secs(q('[data-testid="playback-position"]')?.textContent),
      episode: a ? (a.getAttribute("href").match(/\/episode\/(\w+)/) || [])[1] || "" : "",
      title: (md && md.title) || q('[data-testid="context-item-info-title"]')?.textContent || "",
      show: (md && (md.artist || md.album)) || q('[data-testid="context-item-info-artist"]')?.textContent || "",
      cover: (md && md.artwork && md.artwork.length && md.artwork[md.artwork.length - 1].src) || "",
      playing: state === "playing" ? true : state === "paused" ? false : /pause/i.test(btn?.getAttribute("aria-label") || ""),
    };
  }
  async function inTab(func, args) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: sp.tabId }, world: "MAIN", func, args: args || [] });
    return r && r.result;
  }
  const spClick = (name) => sp && inTab((n) => document.querySelector(`[data-testid="control-button-${n}"]`)?.click(), [name]).catch(() => {});

  // position du lecteur à un instant donné (le lecteur ne l'affiche qu'à la seconde)
  function spPos(wall = Date.now()) {
    if (!sp) return 0;
    if (!sp.samples.length) return (wall - sp.t0) / 1000;
    let s = sp.samples[0];
    for (const x of sp.samples) if (x.wall <= wall) s = x;
    return Math.max(0, s.pos + (s.playing ? Math.min(1.5, (wall - s.wall) / 1000) : 0));
  }

  function spClose() {
    if (!sp) return;
    clearInterval(sp.timer);
    sp = null;
  }

  // ouvre la fiche (nouvelle ou déjà enregistrée) de ce que joue Spotify
  async function spEpisode(info) {
    const id = "sp|" + (info.episode || info.title + "|" + info.show);
    if (ep?.id === id) return;
    const saved = (await chrome.storage.local.get("ep|" + id))["ep|" + id];
    if (ep?.id === id) return;
    const orphan = ep?.unknown ? ep : null;
    ep = saved || { id, direct: true, title: info.title, show: info.show, cover: info.cover, link: info.episode ? "https://open.spotify.com/episode/" + info.episode : "", lines: [], upTo: 0, done: false, added: Date.now() };
    if (orphan && !saved) {
      ep.lines = orphan.lines;
      const { podIndex } = await chrome.storage.local.get("podIndex");
      await chrome.storage.local.set({ podIndex: (podIndex || []).filter((x) => x !== orphan.id) });
      await chrome.storage.local.remove("ep|" + orphan.id);
    }
    analyses = []; now = -1; $("lines").innerHTML = "";
    showHeader();
    addLines(0).then(() => highlight(true));
  }
  function showHeader() {
    document.title = ep.title + " – Kotoba";
    $("ep").innerHTML = `${ep.cover ? `<img src="${esc(ep.cover)}" alt="">` : ""}<div><b>${esc(ep.title)}</b><span class="muted">${esc(ep.show)}</span></div>`;
    $("ep").hidden = false;
  }

  async function spTick() {
    const me = sp;
    if (!me || me.busy) return;
    me.busy = true;
    try {
      // l'état de l'écoute s'affiche même si le lecteur est illisible
      if (++me.n % 4 === 1) {
        const st = await send({ type: "liveStatus" });
        me.listening = !!(st && st.on && st.tabId === me.tabId);
        me.st = st || {};
      }
      let info = null;
      try { info = await inTab(readPlayer); me.tabError = ""; } catch (e) { me.tabError = String(e.message || e); }
      if (sp !== me) return;
      if (!info) { me.noPos = true; spStatus(); return; }
      const t = Date.now();
      if (info.pos == null) me.noPos = true;
      else {
        me.noPos = false;
        const last = me.samples[me.samples.length - 1];
        if (!last || last.raw !== info.pos || last.playing !== info.playing) {
          me.samples.push({ wall: t, raw: info.pos, pos: info.pos, playing: info.playing });
          if (me.samples.length > 240) me.samples.shift();
        }
      }
      me.playing = info.playing;
      // les publicités ne sont pas transcrites
      me.ad = /^(advertisement|publicité|spotify)$/i.test(info.title.trim());
      me.current = info.title ? "sp|" + (info.episode || info.title + "|" + info.show) : "";
      if (info.title && !me.ad && !me.fixed) await spEpisode(info);
      if (me.fixed && me.current !== ep?.id) me.playing = false; // fiche relue : Spotify joue autre chose
      if (me.playing) highlight();
      spStatus();
    } catch (e) {
      if (sp === me) $("spState").textContent = "Erreur : " + String(e.message || e);
    } finally { me.busy = false; }
  }
  function spStatus() {
    $("spStop").hidden = !sp?.listening;
    if (!sp) return void ($("spState").textContent = "");
    if (!sp.listening) return void ($("spState").textContent = (sp.tabError ? "Onglet Spotify inaccessible : " + sp.tabError + " " : "") + "Kotoba n'écoute pas. Pour écrire la suite : onglet Spotify → icône Kotoba → « Transcrire Spotify en direct ».");
    const st = sp.st || {}, w = st.whisper;
    const engine = st.engine === "local" ? "Whisper local" : st.engine === "whisper" ? "Whisper API" : "reconnaissance de Chrome";
    const parts = [sp.ad ? "Publicité : pas de transcription." : sp.playing ? "● À l'écoute : le texte arrive quelques secondes après le son." : "En pause."];
    parts.push(`Moteur : ${engine}${w?.loading ? " (modèle en cours de chargement)" : ""}. Phrases reçues : ${sp.heard}.`);
    if (w?.lastError) parts.push("Erreur Whisper : " + w.lastError);
    if (sp.tabError) parts.push("Onglet Spotify inaccessible : " + sp.tabError);
    if (sp.noPos) parts.push("Position du lecteur illisible : les minutages comptent depuis le début de l'écoute.");
    if (!sp.heard && Date.now() - sp.t0 > 25000) parts.push("Rien reçu pour l'instant : envoie-moi une capture de cette ligne.");
    $("spState").textContent = parts.join(" ");
  }

  async function openDirect(saved, tabId) {
    reset();
    $("direct").hidden = false;
    if (saved) { ep = saved; showHeader(); addLines(0); }
    if (tabId == null) tabId = (await chrome.tabs.query({ url: "https://open.spotify.com/*" }))[0]?.id;
    else if (!saved) say("Lance l'épisode sur Spotify : le texte s'écrit ici au fil de l'écoute, et reste enregistré (le son, lui, n'est pas gardé).");
    if (tabId == null) { $("spStop").hidden = true; $("spState").textContent = "Ouvre l'épisode sur open.spotify.com pour que le texte suive la lecture."; return; }
    sp = { tabId, fixed: !!saved, samples: [], playing: false, listening: false, n: 0, t0: Date.now(), heard: 0 };
    sp.timer = setInterval(spTick, 500);
    spTick();
  }

  // une phrase reconnue : on la date avec la position qu'avait le lecteur quand elle a été dite
  function spLine(msg) {
    const t = Date.now();
    if (!msg.final) { sp.utterance = sp.utterance || t - 1000; $("interim").textContent = msg.text.slice(-80); return; }
    const said = msg.ago != null ? t - msg.ago * 1000 : sp.utterance || t - 3000;
    sp.utterance = null;
    $("interim").textContent = "";
    sp.heard++;
    if (sp.ad || !P.JP.test(msg.text)) return;
    // ne jamais perdre le texte : sans titre lisible sur le lecteur, il va dans une fiche à part
    if (!ep) {
      const day = new Date();
      ep = { id: "sp|inconnu|" + day.getTime(), unknown: true, direct: true, title: "Écoute Spotify du " + day.toLocaleDateString("fr-FR"), show: "Titre illisible sur le lecteur", cover: "", link: "", lines: [], upTo: 0, done: false, added: day.getTime() };
      showHeader();
    }
    // fiche relue : on ne complète que si Spotify joue bien cet épisode
    if (sp.current && sp.current !== ep.id) return;
    const start = Math.round(spPos(said) * 10) / 10;
    // passage réécouté : la phrase est déjà là
    if (ep.lines.some((l) => start >= l.start - 1.5 && start < l.end - 0.5)) return;
    const line = { start, end: start + Math.max(2, msg.text.length * 0.18), text: msg.text.trim() };
    let i = ep.lines.findIndex((l) => l.start > start);
    if (i < 0) i = ep.lines.length;
    ep.lines.splice(i, 0, line);
    analyses.splice(i, 0, undefined);
    ep.upTo = Math.max(ep.upTo || 0, line.end);
    say("");
    insertLine(i);
    save();
  }
  async function insertLine(i) {
    const box = $("lines"), d = document.createElement("div"), mine = ep, line = ep.lines[i];
    d.className = "ln";
    box.insertBefore(d, box.children[i] || null);
    // phrase ajoutée au milieu (retour en arrière) : les suivantes changent de numéro
    const redraw = () => [...box.children].forEach((x, k) => { if (k >= i) { x.dataset.i = k; x.innerHTML = lineHTML(k); } });
    redraw();
    now = -1;
    for (const x of box.querySelectorAll(".now")) x.classList.remove("now");
    highlight(true);
    const r = await send({ type: "analyzeMany", texts: [line.text] });
    const k = mine === ep ? ep.lines.indexOf(line) : -1;
    if (k < 0 || !r.items) return;
    analyses[k] = r.items[0];
    box.children[k].innerHTML = lineHTML(k);
  }
  chrome.runtime.onMessage.addListener((msg) => {
    if (!sp || msg.tabId !== sp.tabId) return;
    if (msg.type === "liveText") spLine(msg);
    else if (msg.type === "liveState" && (msg.error || msg.note)) say(msg.error || msg.note, !!msg.error);
  });
  $("spPlay").onclick = () => spClick("playpause");
  $("spBack").onclick = () => spClick("seek-back-15");
  $("spStop").onclick = async () => { await send({ type: "liveStop" }); if (sp) sp.listening = false; spStatus(); };

  R.ready.then(async () => {
    document.querySelector("h1").insertAdjacentHTML("beforeend", ` <small class="muted">v${chrome.runtime.getManifest().version}</small>`);
    const direct = location.hash.match(/^#direct=(\d+)(?:&note=(.*))?/);
    if (direct) {
      await openDirect(null, +direct[1]);
      if (direct[2]) say(decodeURIComponent(direct[2]));
      return;
    }
    // page ouverte autrement pendant que Kotoba écoute Spotify : on s'y raccroche
    const st = await send({ type: "liveStatus" });
    if (st && st.on && /^https:\/\/open\.spotify\.com\//.test((await chrome.tabs.get(st.tabId).catch(() => null))?.url || "")) return openDirect(null, st.tabId);
    const link = decodeURIComponent(location.hash.slice(1));
    if (link) { $("link").value = link; open(link); }
    else { say("Colle le lien d'un épisode de podcast : Kotoba retrouve le son dans le flux public du podcast, le transcrit, et le texte suit la lecture."); history(); }
  });
})();
