// Bibliothèque : lecture de fichiers de sous-titres (.srt, .ass, .vtt, archives .zip) et préparation des entrées.
(function (global) {
  // Encodage : UTF-8 (avec ou sans BOM), UTF-16 (fréquent pour les .ass) ou Shift-JIS (vieux fichiers japonais)
  function decode(buf) {
    const b = new Uint8Array(buf);
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b);
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch {}
    try { return new TextDecoder("shift_jis").decode(b); } catch {}
    return new TextDecoder("utf-8").decode(b);
  }

  function parseTime(t) {
    const m = String(t).trim().replace(",", ".").match(/(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)/);
    if (!m) return NaN;
    return (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3];
  }
  function parseSubtitles(txt, name) {
    txt = txt.replace(/^﻿/, "").replace(/\r/g, "");
    const cues = [];
    if (/\.(ass|ssa)$/i.test(name) || /^\[Script Info\]/m.test(txt)) {
      let fmt = null;
      for (const line of txt.split("\n")) {
        if (/^Format:/i.test(line) && !fmt && /Text/.test(line) && /Start/.test(line)) fmt = line.slice(7).split(",").map((s) => s.trim().toLowerCase());
        else if (/^Dialogue:/i.test(line) && fmt) {
          const parts = line.slice(9).split(",");
          const text = parts.slice(fmt.length - 1).join(",");
          const clean = text.replace(/\{[^}]*\}/g, "").replace(/\\N|\\n/g, "\n").replace(/\\h/g, " ").trim();
          if (clean) cues.push({ start: parseTime(parts[fmt.indexOf("start")]), text: clean });
        }
      }
    } else {
      for (const block of txt.split(/\n{2,}/)) {
        const lines = block.split("\n");
        const i = lines.findIndex((l) => l.includes("-->"));
        if (i < 0) continue;
        const text = lines.slice(i + 1).join("\n").replace(/<[^>]+>/g, "").replace(/\{\\[^}]*\}/g, "").trim();
        if (text) cues.push({ start: parseTime(lines[i].split("-->")[0]), text });
      }
    }
    return cues.filter((c) => !isNaN(c.start)).sort((x, y) => x.start - y.start);
  }

  // Archive .zip : seulement les fichiers de sous-titres (stockés ou compressés « deflate »)
  async function unzip(buf) {
    const b = new Uint8Array(buf), v = new DataView(buf);
    let e = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 66000); i--) if (v.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error("archive .zip illisible");
    const n = v.getUint16(e + 10, true);
    let p = v.getUint32(e + 16, true);
    const out = [];
    for (let k = 0; k < n; k++) {
      if (v.getUint32(p, true) !== 0x02014b50) break;
      const flags = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
      const nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), off = v.getUint32(p + 42, true);
      const nameBytes = b.subarray(p + 46, p + 46 + nl);
      let name;
      if (flags & 0x800) name = new TextDecoder("utf-8").decode(nameBytes);
      else { try { name = new TextDecoder("utf-8", { fatal: true }).decode(nameBytes); } catch { name = new TextDecoder("shift_jis").decode(nameBytes); } }
      p += 46 + nl + xl + cl;
      if (!/\.(srt|ass|ssa|vtt)$/i.test(name) || /(^|\/)__MACOSX\//.test(name)) continue;
      const lnl = v.getUint16(off + 26, true), lxl = v.getUint16(off + 28, true);
      const data = b.subarray(off + 30 + lnl + lxl, off + 30 + lnl + lxl + csize);
      let raw;
      if (method === 0) raw = data.slice().buffer;
      else if (method === 8) raw = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer();
      else continue;
      out.push({ name: name.split("/").pop(), buf: raw });
    }
    return out;
  }

  // Tri naturel : « épisode 2 » avant « épisode 10 »
  const natural = (a, b) => a.localeCompare(b, "ja", { numeric: true, sensitivity: "base" });
  const stem = (name) => name.replace(/\.(srt|ass|ssa|vtt|zip)$/i, "");
  function commonPrefix(names) {
    if (names.length < 2) return "";
    let p = names[0];
    for (const n of names) while (p && !n.startsWith(p)) p = p.slice(0, -1);
    return p.replace(/\d+$/, "").replace(/[\s_\-.\[(#第]+$/, "").replace(/[\s_\-](ep?|episode)$/i, "").trim();
  }

  // Fichiers choisis par l'utilisateur -> [{ name, group, text }]
  async function readFiles(files) {
    const items = [];
    const plain = [];
    for (const f of files) {
      const buf = await f.arrayBuffer();
      if (/\.zip$/i.test(f.name)) {
        const inner = (await unzip(buf)).sort((x, y) => natural(x.name, y.name));
        for (const x of inner) items.push({ name: stem(x.name), group: stem(f.name), text: decode(x.buf) });
      } else plain.push({ name: stem(f.name), text: decode(buf) });
    }
    plain.sort((x, y) => natural(x.name, y.name));
    const g = commonPrefix(plain.map((x) => x.name)) || (plain.length > 1 ? "Import du " + new Date().toLocaleDateString("fr-FR") : "");
    for (const x of plain) items.push({ name: x.name, group: g, text: x.text });
    return items;
  }

  // analyse : async (textes) -> lignes analysées. Renvoie l'entrée de bibliothèque (sans l'enregistrer)
  async function buildEntry(item, analyzeMany) {
    const cues = parseSubtitles(item.text, item.name + ".srt");
    const jp = /[぀-ヿ㐀-鿿]/;
    const lines = [...new Set(cues.map((c) => c.text.replace(/\n/g, " ")).filter((t) => jp.test(t)))].slice(0, 3000);
    if (lines.length < 5) return null;
    const analyzed = [];
    for (let i = 0; i < lines.length; i += 120) analyzed.push(...(await analyzeMany(lines.slice(i, i + 120))));
    const { counts, ex } = kLemmaCounts(analyzed);
    const last = cues[cues.length - 1];
    return { id: "import:" + (item.group ? item.group + "/" : "") + item.name, title: item.name, group: item.group || "", source: "import", url: "", lines, counts, ex, duration: last ? Math.round(last.start) : 0 };
  }

  const API = { decode, parseSubtitles, unzip, readFiles, buildEntry, natural, commonPrefix };
  global.KotobaLibrary = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof self !== "undefined" ? self : globalThis);
