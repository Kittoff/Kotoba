# Fabrique un faux épisode de podcast japonais (voix OpenJTalk) avec les horaires exacts de chaque phrase :
#   pip install pyopenjtalk-plus numpy ; python make_episode.py
# -> episode.mp3 (débit constant), episode_vbr.mp3, episode.m4a, truth.json
import json, subprocess, os, numpy as np, pyopenjtalk
HERE = os.path.dirname(os.path.abspath(__file__))
SR = 48000
rng = np.random.default_rng(5)
TEXT = """みなさん、こんにちは。
日本語の時間へようこそ。
私は田中さゆりです。
今日も元気に日本語を勉強しましょう。
今日のテーマは、週末の過ごし方です。
みなさんは、週末に何をしますか？
私は先週の土曜日、友達と一緒に京都へ行きました。
朝早く起きて、新幹線に乗りました。
東京から京都まで、だいたい二時間十五分です。
電車の中で、お弁当を食べました。
とても美味しかったです。
京都に着いてから、まず清水寺に行きました。
天気がよかったので、町がきれいに見えました。
でも、人がたくさんいて、少し疲れました。
昼ご飯は、小さいお店でうどんを食べました。
お店の人がとても親切で、京都の歴史について教えてくれました。
午後は、お茶の体験をしました。
お茶を飲む前に、甘いお菓子を食べます。
先生は、ゆっくり飲んでくださいと言いました。
正座をしたので、足が痛くなりました。
でも、とてもいい経験になりました。
夜は、川の近くを散歩しました。
涼しい風が吹いていて、気持ちがよかったです。
友達は写真をたくさん撮っていました。
さて、ここで今日の単語を紹介します。
一つ目は、過ごすです。
過ごすは、時間を使うという意味です。
例えば、家族と週末を過ごすと言います。
二つ目は、体験です。
体験は、自分でやってみることです。
日本に来たら、ぜひお茶の体験をしてみてください。
三つ目は、親切です。
親切な人は、困っている人を助けます。
みなさんの周りに、親切な人はいますか？
日曜日は、家でゆっくりしました。
洗濯をして、部屋を掃除して、それから本を読みました。
最近、新しい小説を読み始めました。
少し難しいですが、とても面白いです。
わからない言葉があったら、辞書で調べます。
毎日少しずつ読むことが大切だと思います。
夕方、母に電話をしました。
母は、元気そうでした。
来月、実家に帰る予定です。
みなさんも、家族に電話をしてみてください。
きっと喜んでくれると思います。
今日のお話は、いかがでしたか？
もしよかったら、感想を送ってください。
来週は、日本の祭りについて話します。
それでは、また来週お会いしましょう。
さようなら。""".strip().split("\n")

def jingle(sec):
    t = np.arange(int(sec * SR)) / SR
    x = np.zeros_like(t)
    for i, f in enumerate([523, 659, 784, 1047, 784, 659]):
        s = i * 0.45
        e = np.where(t >= s, np.exp(-(t - s) * 2.5), 0)
        x += e * (np.sin(2 * np.pi * f * t) + 0.4 * np.sin(4 * np.pi * f * t))
    return 0.12 * x / np.max(np.abs(x))

out, truth, pos = [], [], 0.0
def add(x):
    global pos
    out.append(x.astype(np.float32)); pos += len(x) / SR
add(jingle(5.0)); add(np.zeros(int(0.8 * SR)))
for i, s in enumerate(TEXT):
    x, sr = pyopenjtalk.tts(s, speed=1.0)
    x = (x / 32768.0).astype(np.float32) * 0.7
    # silences que le synthétiseur ajoute au début et à la fin
    a = np.where(np.abs(x) > 0.01)[0]
    lead, tail = a[0] / SR, (len(x) - a[-1]) / SR
    truth.append({"text": s, "start": round(pos + lead, 3), "end": round(pos + len(x) / SR - tail, 3)})
    add(x)
    add(np.zeros(int(rng.uniform(0.05, 0.55) * SR)))
    if s.startswith("友達は写真"): add(jingle(4.0))   # virgule musicale au milieu
add(np.zeros(int(0.5 * SR))); add(jingle(4.0))
x = np.concatenate(out)
x = x + 0.0008 * rng.standard_normal(len(x)).astype(np.float32)   # souffle léger
raw = (np.clip(np.stack([x, x], 1), -1, 1) * 32767).astype("<i2").tobytes()
def enc(name, *args):
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "s16le", "-ar", str(SR), "-ac", "2", "-i", "-", *args, os.path.join(HERE, name)], input=raw, check=True)
enc("episode.mp3", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "128k", "-write_xing", "0", "-id3v2_version", "0")
enc("episode_vbr.mp3", "-ar", "44100", "-c:a", "libmp3lame", "-q:a", "6", "-metadata", "title=VBR")
enc("episode.m4a", "-ar", "44100", "-c:a", "aac", "-b:a", "96k")
json.dump({"duration": len(x) / SR, "lines": truth}, open(os.path.join(HERE, "truth.json"), "w"), ensure_ascii=False, indent=0)
print("durée", round(len(x) / SR, 1), "s,", len(truth), "phrases")
