"""Construit le dictionnaire de l'extension à partir de la base JMdict (jamdict.db).

Sortie : ext/dict/jm/<shard>.json, chaque fichier = { "forme": [entrée, ...] }
Entrée : { "k": [kanji], "r": [kana], "c": 1 si courant, "u": 1 si s'écrit en kana, "s": [[pos, gloses]] }
"""
import json
import os
import sqlite3
import sys
from collections import defaultdict

DB = sys.argv[1]
OUT = sys.argv[2]
SHARDS = 512

POS = {
    "noun (common) (futsuumeishi)": "nom",
    "noun or participle which takes the aux. verb suru": "nom-suru",
    "expressions (phrases, clauses, etc.)": "expression",
    "nouns which may take the genitive case particle 'no'": "nom-no",
    "adjectival nouns or quasi-adjectives (keiyodoshi)": "adj-na",
    "transitive verb": "transitif",
    "intransitive verb": "intransitif",
    "Ichidan verb": "verbe ichidan",
    "adverb (fukushi)": "adverbe",
    "adverb taking the 'to' particle": "adverbe-to",
    "adjective (keiyoushi)": "adj-i",
    "suffix": "suffixe",
    "prefix": "préfixe",
    "pronoun": "pronom",
    "conjunction": "conjonction",
    "interjection (kandoushi)": "interjection",
    "particle": "particule",
    "counter": "compteur",
    "numeric": "nombre",
    "auxiliary verb": "auxiliaire",
    "auxiliary adjective": "adj. auxiliaire",
    "noun, used as a suffix": "nom-suffixe",
    "noun, used as a prefix": "nom-préfixe",
    "noun (temporal) (jisoumeishi)": "nom temporel",
    "adverbial noun (fukushitekimeishi)": "nom adverbial",
    "pre-noun adjectival (rentaishi)": "prénominal",
    "Kuru verb - special class": "verbe kuru",
    "suru verb - included": "verbe suru",
    "suru verb - special class": "verbe suru",
    "copula": "copule",
}
COMMON = {"news1", "ichi1", "spec1", "spec2", "gai1"}


def short_pos(t):
    if t in POS:
        return POS[t]
    if t.startswith("Godan verb"):
        return "verbe godan"
    if "adjective" in t:
        return "adj"
    return t.split(" (")[0]


def main():
    c = sqlite3.connect(DB)
    entries = defaultdict(lambda: {"k": [], "r": [], "c": 0, "u": 0, "s": []})
    kanji_common = {row[0] for row in c.execute("select kid from KJP where text in (%s)" % ",".join("?" * len(COMMON)), list(COMMON))}
    kana_common = {row[0] for row in c.execute("select kid from KNP where text in (%s)" % ",".join("?" * len(COMMON)), list(COMMON))}
    for kid, idseq, text in c.execute("select ID, idseq, text from Kanji order by ID"):
        e = entries[idseq]
        e["k"].append(text)
        if kid in kanji_common:
            e["c"] = 1
    for kid, idseq, text in c.execute("select ID, idseq, text from Kana order by ID"):
        e = entries[idseq]
        e["r"].append(text)
        if kid in kana_common:
            e["c"] = 1

    pos = defaultdict(list)
    for sid, t in c.execute("select sid, text from pos"):
        p = short_pos(t)
        if p not in pos[sid]:
            pos[sid].append(p)
    uk = {row[0] for row in c.execute("select sid from misc where text = 'word usually written using kana alone'")}
    gloss = defaultdict(list)
    for sid, t in c.execute("select sid, text from SenseGloss where lang = 'eng'"):
        gloss[sid].append(t)
    last_pos = {}
    for sid, idseq in c.execute("select ID, idseq from Sense order by ID"):
        if sid not in gloss:
            continue
        e = entries[idseq]
        p = pos.get(sid) or last_pos.get(idseq, [])
        last_pos[idseq] = p
        e["s"].append([", ".join(p), "; ".join(gloss[sid])])
        if sid in uk and len(e["s"]) == 1:
            e["u"] = 1

    shards = [defaultdict(list) for _ in range(SHARDS)]
    count = 0
    for e in entries.values():
        if not e["s"] or not e["r"]:
            continue
        count += 1
        e["s"] = e["s"][:8]
        compact = {k: v for k, v in e.items() if v}
        for form in dict.fromkeys(e["k"] + e["r"]):
            shards[shard_of(form)][form].append(compact)
    os.makedirs(OUT, exist_ok=True)
    total = 0
    for i, s in enumerate(shards):
        for form in s:
            s[form].sort(key=lambda x: -x.get("c", 0))
        data = json.dumps(s, ensure_ascii=False, separators=(",", ":"))
        total += len(data.encode())
        with open(os.path.join(OUT, f"{i}.json"), "w", encoding="utf-8") as f:
            f.write(data)
    print(f"{count} entrées, {total / 1e6:.1f} Mo")


def shard_of(s):
    # FNV-1a 32 bits sur les unités UTF-16, identique à la version JS
    h = 0x811C9DC5
    b = s.encode("utf-16-le")
    for i in range(0, len(b), 2):
        h ^= b[i] | (b[i + 1] << 8)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h % SHARDS


if __name__ == "__main__":
    main()
