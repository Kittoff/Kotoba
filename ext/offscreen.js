// Document caché (Chrome) : moteur d'analyse + transcription du son de l'onglet.
kotobaEngine.load();

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== "offscreen" || /^(live|coach)/.test(msg.type)) return false;
  kotobaEngine.handle(msg).then(sendResponse, (e) => sendResponse({ error: String(e) }));
  return true;
});

// ---------- Transcription automatique du son de l'onglet ----------
// Chrome coupe ou fige parfois la reconnaissance (pauses, musique continue) : on filtre le son
// pour faire ressortir les voix, on surveille la session et on la relance au bon moment.
let live = null;

function livePost(type, data) {
  if (!live) return;
  chrome.runtime.sendMessage({ type, tabId: live.tabId, ...data }).catch(() => {});
}

function level() {
  const a = live.analyser, buf = live.levelBuf;
  a.getFloatTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / buf.length);
}

function startRecognition() {
  const R = self.SpeechRecognition || self.webkitSpeechRecognition;
  if (!R) throw new Error("La reconnaissance vocale n'est pas disponible dans ce navigateur (Chrome 135 ou plus récent requis).");
  const rec = new R();
  rec.lang = live.lang;
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  const now = Date.now();
  live.rec = rec;
  live.sessionStart = now;
  live.lastEvent = now;
  live.started = false;
  live.lastFinal = 0;
  live.loudSince = 0;
  rec.onstart = () => { if (live && live.rec === rec) { live.started = true; live.lastEvent = Date.now(); } };
  rec.onresult = (e) => {
    if (!live || live.rec !== rec) return;
    live.errors = 0;
    live.lastEvent = Date.now();
    let fin = "", interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) fin += r[0].transcript;
      else interim += r[0].transcript;
    }
    const W = live.whisper;
    if (fin.trim()) {
      live.lastFinal = Date.now();
      if (!W || whisperDown(W)) livePost("liveText", { text: fin.trim(), final: true });
      // Whisper livrera le texte précis ; sinon (délai de 5 s) on affichera celui de Chrome
      else if (Date.now() - W.lastResultAt > 2000) W.pending = { text: fin.trim(), t: Date.now() };
    }
    if (interim.trim()) livePost("liveText", { text: interim.trim(), final: false });
  };
  rec.onerror = (e) => {
    if (!live || live.rec !== rec) return;
    if (e.error === "no-speech" || e.error === "aborted") return;
    live.errors = (live.errors || 0) + 1;
    const fatal = ["not-allowed", "service-not-allowed", "audio-capture", "language-not-supported"].includes(e.error) || live.errors >= 4;
    if (live.whisper) { if (fatal) live.whisper.previewDead = true; return; } // Whisper continue sans l'aperçu de Chrome
    const why = e.error === "network" ? "connexion au service de reconnaissance vocale impossible (Internet requis)" : e.error;
    if (fatal || live.errors === 1) livePost("liveState", { on: !fatal, error: `Transcription : ${why}` });
    if (fatal) liveStop();
  };
  rec.onend = () => {
    // Session terminée par Chrome : relance immédiate (avec attente seulement après des erreurs)
    if (live && !live.stopped && live.rec === rec) {
      if (live.whisper && live.whisper.previewDead) return;
      const delay = live.errors ? 1000 * live.errors : 0;
      setTimeout(() => { if (live && !live.stopped && live.rec === rec) restart(); }, delay);
    }
  };
  rec.start(live.track);
}

function restart() {
  if (!live || live.stopped) return;
  const old = live.rec;
  try { startRecognition(); } catch {}
  try { old && old.abort(); } catch {}
}

function whisperDown(W) { return W.client.disabled || !!W.client.loading || !!W.client.stats.lastError; }

// Moteur local : un seul worker, gardé quelques minutes après l'arrêt pour redémarrer sans recharger le modèle
let localHostInst = null;
function localHost() { return localHostInst || (localHostInst = new KotobaWhisper.LocalHost()); }

function watchdog() {
  if (!live || live.stopped) return;
  const now = Date.now();
  const W = live.whisper;
  if (W) {
    // Whisper n'a rien renvoyé 5 s après une phrase de Chrome : on affiche celle de Chrome
    if (W.pending && now - W.pending.t > 5000) { livePost("liveText", { text: W.pending.text, final: true }); W.pending = null; }
    if (W.previewDead || !W.preview) return;
  }
  const loud = level() > 0.012;
  if (loud) { if (!live.loudSince) live.loudSince = now; } else live.loudSince = 0;
  const age = now - live.sessionStart;
  const silentFor = now - live.lastEvent;
  // 1. La session n'a jamais démarré
  if (!live.started && age > 4000) return restart();
  // 2. Session figée : du son depuis longtemps mais plus aucun résultat
  if (live.started && live.loudSince && now - live.loudSince > 6000 && silentFor > 7000) return restart();
  // 3. Session ancienne : on la renouvelle juste après une phrase finie ou pendant un silence,
  //    pour ne pas perdre de mots quand Chrome la coupe de lui-même
  if (age > 45000 && (now - live.lastFinal < 1200 || !loud)) return restart();
  if (age > 75000) return restart();
}

// RNNoise (réseau de neurones de suppression du bruit), chargé une seule fois
let rnnoiseLib = null;
async function loadRnnoise() {
  if (!rnnoiseLib) rnnoiseLib = import(chrome.runtime.getURL("lib/rnnoise.js")).then((m) => m.Rnnoise.load());
  return rnnoiseLib;
}

async function liveStart(streamId, tabId, lang, opts = {}) {
  await liveStop();
  const level = opts.voiceLevel || (opts.voiceIso === false ? "off" : "doux");
  const iso = level !== "off";
  const engine = opts.engine === "local" ? "local" : opts.engine === "whisper" && opts.whisper && opts.whisper.key ? "whisper" : "chrome";
  const needProc = iso || engine !== "chrome"; // Whisper a besoin de la détection de voix pour découper les phrases
  if (localHostInst) { if (engine === "local") clearTimeout(localHostInst.idleTimer); else localHostInst.idleStop(30000); }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
    video: false,
  });
  const ctx = new AudioContext({ sampleRate: 48000 });
  const src = ctx.createMediaStreamSource(stream);
  // La capture coupe le son de l'onglet : on le renvoie vers les haut-parleurs
  const direct = ctx.createGain();
  src.connect(direct); direct.connect(ctx.destination);

  // 1. Isolation de la voix : centre de la stéréo + RNNoise + porte (voir voice.js)
  let entry = src, proc = null, denoise = null, whisper = null, seg = null;
  if (needProc) {
    try {
      const rn = await loadRnnoise();
      denoise = rn.createDenoiseState();
    } catch (e) {
      console.warn("RNNoise indisponible", e);
    }
    const preset = KotobaVoice.PRESETS[level] || KotobaVoice.PRESETS.doux;
    const isolator = new KotobaVoice.VoiceIsolator(Object.assign({ denoiser: denoise }, preset));
    if (engine !== "chrome") {
      const lang2 = String(lang || "ja-JP").split("-")[0];
      const hooks = {
        onText: (text, job) => {
          if (!live || !live.whisper) return;
          live.whisper.lastResultAt = Date.now();
          live.whisper.pending = null;
          livePost("liveText", { text, final: true, engine: "whisper", ago: (Date.now() - job.startWall) / 1000 });
        },
        onEmpty: () => { if (live && live.whisper) { live.whisper.lastResultAt = Date.now(); live.whisper.pending = null; } },
        onError: (message) => livePost("liveState", { on: true, note: message }),
      };
      let client, preview;
      if (engine === "local") {
        const lo = opts.local || {};
        const expect = (KotobaWhisper.LOCAL.QUALITIES[lo.quality] || KotobaWhisper.LOCAL.QUALITIES.quality).mb * 1e6;
        let lastPct = -1;
        hooks.onProgress = (p) => {
          const pct = Math.min(99, Math.floor((10 * p.loaded) / Math.max(p.total, expect)) * 10);
          if (pct >= 10 && pct !== lastPct) { lastPct = pct; livePost("liveState", { on: true, note: `Whisper local : téléchargement du modèle ${pct} %…` }); }
        };
        client = new KotobaWhisper.LocalWhisperClient({ model: lo.model || undefined, quality: lo.quality || undefined, lang: lang2 }, hooks, localHost());
        client.ready.then(() => {
          if (live && live.whisper && live.whisper.client === client && !client.disabled) livePost("liveState", { on: true, note: "Whisper local prêt" + (client.stats.gpu ? " (" + client.stats.gpu + ")" : "") + "." });
        });
        preview = lo.preview !== false;
      } else {
        const wo = opts.whisper;
        client = new KotobaWhisper.WhisperClient({ key: wo.key, url: wo.url || undefined, model: wo.model || undefined, lang: lang2 }, hooks);
        preview = wo.preview !== false;
      }
      whisper = { client, preview, pending: null, lastResultAt: 0, previewDead: false };
      seg = new KotobaWhisper.Segmenter((s) => client.enqueue(s));
      isolator.onFrame = (f, p) => seg.frame(f, p);
    }
    proc = ctx.createScriptProcessor(4096, 2, 1);
    proc.channelCountMode = "explicit";
    proc.channelCount = 2;
    let lastCb = 0;
    proc.onaudioprocess = (e) => {
      const ib = e.inputBuffer;
      const L = ib.getChannelData(0), R = ib.numberOfChannels > 1 ? ib.getChannelData(1) : L;
      const outBlock = e.outputBuffer.getChannelData(0);
      isolator.process(L, R, outBlock);
      if (seg && !denoise) seg.block(outBlock); // sans RNNoise : détection de voix par l'énergie
      if (live) {
        live.vad = isolator.vad;
        live.underruns = isolator.underruns;
        const now = performance.now();
        if (lastCb) live.maxGap = Math.max(live.maxGap || 0, now - lastCb); // retard entre deux appels : > 90 ms = coupure possible
        lastCb = now;
      }
    };
    src.connect(proc);
    entry = proc;
  }

  // 2. Chaîne « voix » : coupe les très graves, adoucit les aigus, un peu de présence,
  //    compression légère (pas de « pompage »), limiteur de sécurité contre la saturation
  const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 100; hp.Q.value = 0.7;
  const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 7500; lp.Q.value = 0.7;
  const presence = ctx.createBiquadFilter(); presence.type = "peaking"; presence.frequency.value = 2500; presence.Q.value = 0.8; presence.gain.value = 2;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -34; comp.knee.value = 24; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.25;
  const gain = ctx.createGain(); gain.gain.value = 2;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.05;
  const dest = ctx.createMediaStreamDestination();
  entry.connect(hp); hp.connect(lp); lp.connect(presence); presence.connect(comp); comp.connect(gain); gain.connect(limiter); limiter.connect(dest);
  const analyser = ctx.createAnalyser(); analyser.fftSize = 2048;
  limiter.connect(analyser);
  // Option « écouter la voix isolée » : on entend ce que reçoit la reconnaissance
  const monitor = ctx.createGain(); monitor.gain.value = 0;
  limiter.connect(monitor); monitor.connect(ctx.destination);

  const track = dest.stream.getAudioTracks()[0];
  live = { tabId, stream, ctx, track, analyser, levelBuf: new Float32Array(analyser.fftSize), lang: lang || "ja-JP", stopped: false, rec: null, errors: 0, direct, monitor, proc, denoise, iso: iso && !!denoise, level, engine, whisper, seg, vad: 0, underruns: 0, maxGap: 0, out: limiter };
  setMonitor(!!opts.monitor);
  stream.getAudioTracks()[0].onended = () => liveStop();
  try {
    if (!whisper || whisper.preview) startRecognition();
  } catch (e) {
    if (!whisper) { await liveStop(); throw e; }
    whisper.previewDead = true; // pas d'aperçu Chrome, mais Whisper fonctionne
  }
  live.timer = setInterval(watchdog, 500);
  livePost("liveState", { on: true, iso: live.iso });
}

function setMonitor(on) {
  if (!live) return;
  const t = live.ctx.currentTime;
  live.direct.gain.setTargetAtTime(on ? 0 : 1, t, 0.03);
  live.monitor.gain.setTargetAtTime(on ? 0.6 : 0, t, 0.03);
  live.monitoring = on;
}

async function liveStop() {
  if (!live) return;
  const l = live;
  l.stopped = true;
  clearInterval(l.timer);
  if (l.proc) l.proc.onaudioprocess = null;
  try { l.denoise && l.denoise.destroy(); } catch {}
  try { l.rec && l.rec.abort(); } catch {}
  try { l.whisper && l.whisper.client.abort(); } catch {}
  if (l.engine === "local" && localHostInst) localHostInst.idleStop(5 * 60000);
  l.stream.getTracks().forEach((t) => t.stop());
  try { await l.ctx.close(); } catch {}
  chrome.runtime.sendMessage({ type: "liveState", tabId: l.tabId, on: false }).catch(() => {});
  live = null;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== "offscreen" || !/^live/.test(msg.type)) return false;
  (async () => {
    if (msg.type === "liveStart") { await liveStart(msg.streamId, msg.tabId, msg.lang, msg.opts || {}); return { ok: true, iso: live && live.iso }; }
    if (msg.type === "liveConfig") { if (msg.monitor !== undefined) setMonitor(!!msg.monitor); return { ok: true }; }
    if (msg.type === "liveStop") { await liveStop(); return { ok: true }; }
    if (msg.type === "liveStatus") return { on: !!live, tabId: live && live.tabId, iso: live && live.iso, monitoring: live && live.monitoring, vad: live ? Math.round(live.vad * 100) : 0, level: live && live.level, underruns: live ? live.underruns : 0, maxGap: live ? Math.round(live.maxGap) : 0, engine: live && live.engine, whisper: live && live.whisper ? Object.assign({ down: whisperDown(live.whisper), loading: !!live.whisper.client.loading }, live.whisper.client.stats) : null };
  })().then(sendResponse, (e) => sendResponse({ error: String(e.message || e) }));
  return true;
});

// ---------- Coach de prononciation : enregistrement du micro, intonation et transcription ----------
// Le micro appartient à l'extension (autorisé une fois dans mic.html), pas aux sites visités.
let coach = null, coachLast = null, coachPlayer = null;

function coachPost(ev) {
  if (!coach) return;
  chrome.runtime.sendMessage(Object.assign({ type: "coachEvent", tabId: coach.tabId, id: coach.id }, ev)).catch(() => {});
}

async function coachStart(msg) {
  await coachCancel();
  let stream;
  // Le document caché ne peut pas afficher la demande d'autorisation : sans accord préalable (mic.html), on le dit tout de suite
  try {
    const perm = await navigator.permissions.query({ name: "microphone" });
    if (perm.state !== "granted") return { error: "Kotoba n'a pas encore le droit d'utiliser ton micro.", code: "micperm" };
  } catch {}
  try {
    stream = await Promise.race([
      navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }),
      new Promise((_, no) => setTimeout(() => no(Object.assign(new Error("délai dépassé"), { name: "NotAllowedError" })), 8000)),
    ]);
  } catch (e) {
    const n = e && e.name;
    if (n === "NotAllowedError" || n === "SecurityError") return { error: "Kotoba n'a pas encore le droit d'utiliser ton micro.", code: "micperm" };
    if (n === "NotFoundError" || n === "OverconstrainedError") return { error: "Aucun micro trouvé.", code: "nomic" };
    return { error: "Micro indisponible : " + (e.message || n), code: "nomic" };
  }
  const ctx = new AudioContext({ sampleRate: 48000 });
  const src = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain(); mute.gain.value = 0;
  src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
  const c = coach = {
    id: msg.id, tabId: msg.tabId, ctx, stream, proc, chunks: [], t0: performance.now(), engine: msg.engine || { engine: "chrome" },
    maxSec: Math.min(30, Math.max(4, msg.maxSec || 10)), floor: null, speechRun: 0, started: false, silent: 0, lastLevel: 0,
    finals: "", interim: "", rec: null, recEnded: null, done: false,
  };
  const blockSec = 4096 / 48000;
  proc.onaudioprocess = (e) => {
    if (coach !== c || c.done) return;
    const x = Float32Array.from(e.inputBuffer.getChannelData(0));
    c.chunks.push(x);
    let s = 0;
    for (let i = 0; i < x.length; i++) s += x[i] * x[i];
    const rms = Math.sqrt(s / x.length);
    const el = (performance.now() - c.t0) / 1000;
    if (el < 0.35) { c.floor = c.floor == null ? rms : Math.min(c.floor, rms); return; }
    const thr = Math.max(0.012, (c.floor || 0.003) * 3.2);
    if (rms > thr) { c.speechRun++; c.silent = 0; if (c.speechRun >= 3) c.started = true; } else { c.speechRun = 0; c.silent += blockSec; }
    const now = performance.now();
    if (now - c.lastLevel > 90) { c.lastLevel = now; coachPost({ ev: "level", level: Math.min(1, rms / 0.15), speaking: rms > thr, sec: el }); }
    if (c.started && c.silent >= 1.2) coachFinish("silence");
    else if (!c.started && el > 7) coachFinish("nothing");
    else if (el >= c.maxSec) coachFinish("max");
  };
  // Reconnaissance de Chrome en direct : moteur principal, ou filet de sécurité si l'aperçu est permis
  const E = c.engine;
  if (E.engine === "chrome" || E.preview !== false) {
    try {
      const R = self.SpeechRecognition || self.webkitSpeechRecognition;
      const rec = new R();
      rec.lang = "ja-JP"; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 1;
      rec.onresult = (e) => {
        let fin = "", inter = "";
        for (let i = 0; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) fin += r[0].transcript; else inter += r[0].transcript; }
        c.finals = fin; c.interim = inter;
      };
      c.recEnded = new Promise((ok) => { rec.onend = ok; rec.onerror = () => {}; });
      rec.start(stream.getAudioTracks()[0]);
      c.rec = rec;
    } catch (e) {
      c.rec = null;
      if (E.engine === "chrome") { await coachCancel(); return { error: "La reconnaissance vocale de Chrome est indisponible (Chrome 135 ou plus récent requis).", code: "engine" }; }
    }
  }
  return { ok: true, engine: E.engine };
}

function coachRelease(c) {
  c.proc.onaudioprocess = null;
  c.stream.getTracks().forEach((t) => t.stop());
  c.ctx.close().catch(() => {});
}

async function coachFinish(reason) {
  const c = coach;
  if (!c || c.done) return;
  c.done = true;
  coachRelease(c);
  const n = c.chunks.reduce((a, x) => a + x.length, 0), pcm = new Float32Array(n);
  let o = 0;
  for (const x of c.chunks) { pcm.set(x, o); o += x.length; }
  coachLast = { pcm, sr: 48000 };
  const dur = n / 48000;
  coachPost({ ev: "stopped", reason, dur });
  if (reason === "nothing" && !c.started) {
    try { c.rec && c.rec.abort(); } catch {}
    coachPost({ ev: "result", text: "", nothing: true, dur });
    coach = null;
    return;
  }
  const pitch = Array.from(KotobaPitch.f0(pcm, 48000), (v) => Math.round(v * 10) / 10);
  let text = "", engine = c.engine.engine, note = "";
  try {
    if (engine === "local" || engine === "whisper") text = await coachWhisper(c, pcm, dur);
  } catch (e) {
    note = String(e.message || e);
  }
  if (c.rec) {
    try { c.rec.stop(); } catch {}
    await Promise.race([c.recEnded, new Promise((ok) => setTimeout(ok, 4000))]);
  }
  if (!text && c.rec) {
    text = (c.finals + c.interim).trim();
    if (text && engine !== "chrome") { note = (note ? note + " " : "") + "Texte de la reconnaissance de Chrome utilisé à la place."; engine = "chrome"; }
  }
  coachPost({ ev: "result", text, engine, note, pitch, dur });
  if (coach === c) coach = null;
}

function coachWhisper(c, pcm, dur) {
  const E = c.engine;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Whisper ne répond pas.")), E.engine === "local" ? 90000 : 30000);
    const end = (f, v) => { clearTimeout(timer); f(v); };
    const hooks = {
      onText: (t) => end(resolve, t),
      onEmpty: () => end(resolve, ""),
      onError: (m, fatal) => { if (fatal !== false) end(reject, new Error(m)); },
    };
    const job = { pcm, dur, startWall: Date.now(), meanVad: 1 };
    if (E.engine === "local") {
      const h = localHost();
      clearTimeout(h.idleTimer);
      const lo = E.local || {};
      const client = new KotobaWhisper.LocalWhisperClient({ model: lo.model || undefined, quality: lo.quality || undefined, lang: "ja" }, hooks, h);
      client.ready.then(() => { if (!client.disabled) client.enqueue(job); }).finally(() => { if (!live) h.idleStop(5 * 60000); });
    } else {
      const w = E.whisper || {};
      new KotobaWhisper.WhisperClient({ key: w.key, url: w.url || undefined, model: w.model || undefined, lang: "ja" }, hooks).enqueue(job);
    }
  });
}

async function coachCancel() {
  const c = coach;
  coach = null;
  if (!c) return;
  c.done = true;
  try { c.rec && c.rec.abort(); } catch {}
  coachRelease(c);
}

let playCtx = null;
async function coachPlay() {
  if (!coachLast) return { error: "Rien à écouter." };
  if (coachPlayer) { try { coachPlayer.stop(); } catch {} }
  playCtx = playCtx || new AudioContext({ sampleRate: 48000 });
  if (playCtx.state === "suspended") await playCtx.resume();
  const b = playCtx.createBuffer(1, coachLast.pcm.length, coachLast.sr);
  b.copyToChannel(coachLast.pcm, 0);
  const s = playCtx.createBufferSource();
  s.buffer = b;
  s.connect(playCtx.destination);
  s.start();
  coachPlayer = s;
  return { ok: true, dur: b.duration };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== "offscreen" || !/^coach/.test(msg.type)) return false;
  (async () => {
    if (msg.type === "coachStart") return coachStart(msg);
    if (msg.type === "coachStop") { if (coach && !coach.done) coachFinish("manual"); return { ok: true }; }
    if (msg.type === "coachCancel") { await coachCancel(); return { ok: true }; }
    if (msg.type === "coachPlay") return coachPlay();
    return { error: "inconnu" };
  })().then(sendResponse, (e) => sendResponse({ error: String(e.message || e) }));
  return true;
});
