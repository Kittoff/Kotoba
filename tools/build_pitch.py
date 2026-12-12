"""Construit les données d'accent de hauteur de l'extension à partir de accents.txt (Kanjium, CC BY-SA 4.0).

python3 tools/build_pitch.py accents.txt ext/dict/pitch
Sortie : <dossier>/<shard>.json, chaque fichier = { "écriture": { "lecture en hiragana": [accents] } }
Le numéro de shard est celui de KotobaAnalyzer.shardOf (FNV-1a sur les unités UTF-16), avec 512 shards.
"""
import json
import os
import re
import sys
from collections import defaultdict

SHARDS = 512


def shard_of(s):
    h = 0x811C9DC5
    b = s.encode("utf-16-le")
    for i in range(0, len(b), 2):
        h ^= b[i] | (b[i + 1] << 8)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h % SHARDS


def to_hira(s):
    return "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in s)


def main():
    src, out = sys.argv[1], sys.argv[2]
    shards = defaultdict(lambda: defaultdict(dict))
    n = 0
    for line in open(src, encoding="utf-8"):
        parts = line.rstrip("\n").split("\t")
        if len(parts) != 3:
            continue
        word, reading, acc = parts
        nums = []
        for x in re.findall(r"\d+", acc):  # « (副)0,(名)3 » : les accents de chaque nature, sans doublon
            if int(x) not in nums:
                nums.append(int(x))
        if not nums:
            continue
        rd = to_hira(reading or word)
        entry = shards[shard_of(word)][word]
        if rd not in entry:
            entry[rd] = nums
            n += 1
    os.makedirs(out, exist_ok=True)
    for i in range(SHARDS):
        with open(os.path.join(out, f"{i}.json"), "w", encoding="utf-8") as f:
            json.dump(shards.get(i, {}), f, ensure_ascii=False, separators=(",", ":"))
    print(f"{n} lectures dans {SHARDS} fichiers")


if __name__ == "__main__":
    main()
