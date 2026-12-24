# /// script
# dependencies = ["numpy", "scipy"]
# ///
"""The launch video's music and sounds, made from scratch (no samples, so no licence). `uv run video/soundtrack.py`
With a clip's name (`uv run video/soundtrack.py ask`), it works in video/.out/ask/.
Reads video/.out/sounds.json (render.ts writes it: the scenes with their kind of music, which sound when); writes video/.out/soundtrack.wav."""
import json
import sys
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, fftconvolve, sosfilt

SR, BEAT, BAR = 48000, 0.6, 2.4
OUT = Path(__file__).parent.joinpath(".out", *sys.argv[1:])
SHOWN = json.loads((OUT / "sounds.json").read_text())
END = SHOWN["end"]
# The music steps back where the read is blocked.
BLOCK = next((s["t"] for s in SHOWN["sounds"] if s["type"] == "blocked"), None)
N = int((END + 1) * SR)
rng = np.random.default_rng(7)


def hz(midi):
    return 440 * 2 ** ((midi - 69) / 12)


def filt(x, f, kind="low", order=2):
    return sosfilt(butter(order, f, kind, fs=SR, output="sos"), x, axis=-1)


def time(sec):
    return np.arange(int(sec * SR)) / SR


def env(t, attack, decay):
    return np.minimum(1, t / attack) * np.exp(-t / decay)


def track():
    return np.zeros((2, N))


def put(tr, x, at, gain=1.0, pan=0.0):
    i = int(at * SR)
    if i >= N:
        return
    x = x[: N - i]
    a = (pan + 1) * np.pi / 4
    tr[0, i : i + len(x)] += x * gain * np.cos(a) * 1.41
    tr[1, i : i + len(x)] += x * gain * np.sin(a) * 1.41


# --- Instruments ---
def keys(m, dur=1.6, bright=1.0):
    """A soft electric piano."""
    t, f = time(dur), hz(m)
    mod = 1.3 * bright * np.exp(-t / 0.35) * np.sin(2 * np.pi * f * t)
    tine = 0.25 * bright * np.exp(-t / 0.06) * np.sin(2 * np.pi * f * 7 * t)
    body = np.sin(2 * np.pi * f * t + mod + tine)
    return body * env(t, 0.004, dur / 3) * np.minimum(1, (dur - t) / 0.05)


def pluck(m, dur=0.5):
    t, f = time(dur), hz(m)
    x = np.sin(2 * np.pi * f * t) + 0.35 * np.exp(-t / 0.05) * np.sin(2 * np.pi * f * 4 * t) + 0.2 * np.sin(2 * np.pi * f * 2 * t) * np.exp(-t / 0.1)
    return x * env(t, 0.002, 0.13)


def bell(m, dur=3.0):
    t, f = time(dur), hz(m)
    return sum(a * np.sin(2 * np.pi * f * r * t) * np.exp(-t / d) for r, a, d in [(1, 1, 0.9), (2.0, 0.5, 0.5), (3.01, 0.22, 0.25), (5.4, 0.1, 0.1)]) * np.minimum(1, t / 0.002)


def saws(m, dur):
    t, f = time(dur), hz(m)
    x = sum(2 * ((f * 2 ** (c / 1200) * t + rng.random()) % 1) - 1 for c in (-9, -3, 4, 10)) / 4
    return x * np.minimum(1, t / 0.5) * np.minimum(1, (dur - t) / 0.4)


def bass(m, dur):
    t, f = time(dur), hz(m)
    x = np.sin(2 * np.pi * f * t) + 0.35 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-t / 0.2) + 0.12 * np.sin(2 * np.pi * 3 * f * t) * np.exp(-t / 0.12)
    return np.tanh(x * 1.2) * np.minimum(1, t / 0.006) * np.minimum(1, (dur - t) / 0.04)


def kick(dur=0.4):
    t = time(dur)
    return np.sin(2 * np.pi * (46 * t + 5.2 * (1 - np.exp(-t / 0.028)))) * np.exp(-t / 0.13) + 0.2 * rng.standard_normal(len(t)) * np.exp(-t / 0.003)


def noise(dur, lo, hi, decay, attack=0.001):
    t = time(dur)
    return filt(rng.standard_normal(len(t)), [lo, hi], "band") * env(t, attack, decay)


def clap():
    x = np.zeros(int(0.35 * SR))
    for d, g in [(0, 0.6), (0.011, 0.7), (0.023, 1)]:
        n = noise(0.3, 900, 4200, 0.07 if g == 1 else 0.008)
        i = int(d * SR)
        x[i : i + len(n)] += n * g
    return x


def riser(dur):
    t = time(dur)
    x = rng.standard_normal(len(t))
    p = t / dur
    return (filt(x, [400, 1500], "band") * (1 - p) + filt(x, [2500, 9000], "band") * p) * p**2.5


def whoosh(dur=0.7):
    t = time(dur)
    return filt(rng.standard_normal(len(t)), [350, 2600], "band") * np.sin(np.pi * t / dur) ** 3


# --- The tune: four bars, one chord each (B minor, G, D, A). ---
CHORDS = [[59, 62, 66, 69, 73], [55, 59, 62, 66, 69], [57, 62, 64, 66, 69], [57, 61, 64, 69, 71]]
ROOTS = [35, 31, 38, 33]
ARP = [0, 2, 4, 3, 1, 3, 4, 2, 0, 2, 4, 3, 2, 4, 3, 1]
LEAD = [  # beats in four bars, note
    (0, 78), (0.75, 76), (1.5, 74), (3, 73), (4, 74), (4.75, 71), (6, 69), (8, 78), (8.75, 81), (9.5, 78), (11, 76), (12, 76), (12.75, 73), (14, 69), (15, 71),
]

drums, low, chords, pads, arps, lead, fx = (track() for _ in range(7))

# What plays in each kind of scene, how loud it is (dB), and how muffled (0 to 1).
KINDS = {
    "hush": ("pads sparse long clock", -5, 0.45),
    "lift": ("pads kick bass comp", -1, 0),
    "title": ("pads hats hit long arps", -1.5, 0),
    "build": ("pads kick hats bass arps", -1, 0.12),
    "groove": ("pads kick clap hats bass comp arps", 0, 0),
    "lead": ("pads kick clap hats bass comp arps lead", 0, 0),
    "soft": ("pads hats bass arps", -0.5, 0),
    "tense": ("pads halfkick bass arps clock", -0.5, 0.3),
    "end": ("", 0, 0),
}
SCENES, bars = [], []  # (start, kind); the kind of each bar
for _, n, kind in SHOWN["scenes"]:
    SCENES.append((len(bars) * BAR, kind))
    bars += [kind] * n
kicks = []

for b, kind in enumerate(bars):
    t0, c, root, parts = b * BAR, CHORDS[b % 4], ROOTS[b % 4], KINDS[kind][0].split()
    if kind == "hush":
        c, root = CHORDS[b // 2], ROOTS[b // 2]
    if "pads" in parts:
        for k, m in enumerate(c[:4]):
            put(pads, saws(m, BAR + 0.4), t0, 0.16, (-0.6, 0.5, -0.2, 0.7)[k])
    if "kick" in parts or "halfkick" in parts:
        for q in range(0, 4, 1 if "kick" in parts else 2):
            kicks.append(t0 + q * BEAT)
    if "clap" in parts:
        for q in (1, 3):
            put(drums, clap(), t0 + q * BEAT, 0.34)
    if "hats" in parts:
        for q in range(8):
            put(drums, noise(0.12, 7000, 15000, 0.045 if q % 2 else 0.015), t0 + q * BEAT / 2, 0.2 if q % 2 else 0.08, 0.2)
        for q in range(16):
            put(drums, noise(0.05, 5000, 11000, 0.012, 0.004), t0 + q * BEAT / 4, 0.05 + 0.03 * (q % 4 == 2), -0.35)
    if "clock" in parts:
        for q in range(8):
            put(drums, noise(0.05, 2500, 6000, 0.012), t0 + q * BEAT / 2, 0.16 if q % 2 == 0 else 0.07, 0.3 if q % 2 else -0.3)
    if "bass" in parts:
        for q, d in [(0, 0.4), (0.75, 0.2), (1.5, 0.35), (2.5, 0.2), (3, 0.3), (3.5, 0.2)]:
            put(low, bass(root + (12 if q == 3.5 else 0), d * 1.5), t0 + q * BEAT, 0.4)
    if "long" in parts:
        put(low, bass(root, BAR * 0.95), t0, 0.25 if kind == "hush" else 0.4)
    if "comp" in parts:
        for q, g in [(0, 1), (1.5, 0.7), (2.75, 0.8)]:
            for k, m in enumerate(c):
                put(chords, keys(m, 1.2), t0 + q * BEAT + k * 0.006, 0.12 * g, (k - 2) * 0.2)
    if "hit" in parts:  # one chord, left to ring
        for k, m in enumerate(c):
            put(chords, keys(m, 2.4), t0 + k * 0.012, 0.17, (k - 2) * 0.25)
    if "arps" in parts or ("sparse" in parts and b):
        for q in range(16):
            if "sparse" in parts and q % 4 not in (0, 3):
                continue
            g = 0.11 * (1 if q % 4 == 0 else 0.65)
            put(arps, pluck(c[ARP[q]] + 12), t0 + q * BEAT / 4, g, 0.4 if q % 2 else -0.4)
    if "lead" in parts:
        for q, m in LEAD:
            if int(q // 4) == (b % 4):
                put(lead, pluck(m, 0.9) + 0.4 * keys(m, 0.9), t0 + (q % 4) * BEAT, 0.19, 0.1)

for k in kicks:
    put(drums, kick(), k, 0.62)
# Into each scene that is louder than the one before: a riser and two claps. A soft cymbal on every new kind.
for (_, before), (at, kind) in zip(SCENES, SCENES[1:]):
    if kind != before:
        put(fx, noise(2.5, 3500, 13000, 0.7), at, 0.13 if kind != "tense" else 0.06)
    if KINDS[kind][1] > KINDS[before][1]:
        put(fx, riser(BAR * 0.75), at - BAR * 0.75, 0.08)
        put(drums, clap(), at - 0.6, 0.16)
        put(drums, clap(), at - 0.3, 0.2)
# The end: back to the tune's home chord, left to ring.
CLOSE = SCENES[-1][0]
ENDING = [(CHORDS[0], 35), (CHORDS[3], 33), ([62, 66, 69, 73, 76], 38)]
skip = max(0, len(ENDING) - SHOWN["scenes"][-1][1])  # a short last screen leaves out the first chords
for b, (c, root) in list(enumerate(ENDING))[skip:]:
    at = CLOSE + (b - skip) * BAR
    for k, m in enumerate(c):
        put(chords, keys(m, 4.5 if b == 2 else 2.4), at + k * (0.05 if b == 2 else 0.012), 0.17, (k - 2) * 0.25)
    put(low, bass(root, 4 if b == 2 else 2.2), at, 0.36)
    for q, i in enumerate((0, 2, 4, 2)):
        if b < 2:
            put(arps, pluck(c[i] + 12), at + q * BEAT, 0.12, 0.3 if q % 2 else -0.3)

# --- The sounds of what happens on screen. ---
TONES = {"pop": [74], "mark": [81], "notify": [78, 81], "ok": [74, 81], "end": [73, 66], "bad": [47, 48]}
count = {}
for s in SHOWN["sounds"]:
    kind, at = s["type"], s["t"]
    n = count[kind] = count.get(kind, -1) + 1
    if kind == "key":
        put(fx, noise(0.05, 1800, 5200, 0.009) + 0.25 * noise(0.05, 300, 900, 0.012), at, 0.2 + 0.05 * (n % 3), 0.1)
    elif kind == "type":
        for k in range(9):
            put(fx, noise(0.05, 1800, 5200, 0.008), at + k * 0.055, 0.1)
    elif kind in ("click", "enter"):
        put(fx, noise(0.06, 1200, 4800, 0.008), at, 0.5)
        put(fx, noise(0.06, 1500, 6000, 0.006), at + 0.07, 0.28)
    elif kind == "whoosh":
        put(fx, whoosh(), at - 0.15, 0.26)
    elif kind == "tick":
        put(fx, noise(0.06, 2200, 5200, 0.01), at, 0.35)
        put(fx, pluck(74 + n, 0.3), at, 0.16)
    elif kind == "into":
        put(fx, whoosh(0.4), at - 0.2, 0.2)
        put(fx, pluck([74, 78, 81][n % 3], 0.8) + 0.4 * bell([74, 78, 81][n % 3], 0.8), at + 0.22, 0.16)
        put(fx, kick(0.3), at + 0.22, 0.25)
    elif kind == "logo":
        for k, m in enumerate([62, 69, 74, 78, 81, 86]):
            put(fx, bell(m, 3), at + k * 0.03, 0.065, (k - 2.5) * 0.25)
        put(fx, kick(0.6), at, 0.45)
    elif kind == "blocked":
        t = time(0.5)
        buzz = np.sign(np.sin(2 * np.pi * 92 * t)) * np.exp(-t / 0.12)
        put(fx, filt(buzz, 700), at, 0.3)
        put(fx, kick(0.6), at, 0.45)
        put(fx, noise(0.3, 200, 1800, 0.05), at, 0.25)
    elif kind in TONES:
        for k, m in enumerate(TONES[kind]):
            x = filt(keys(m, 0.9, 2), 900) if kind == "bad" else bell(m, 1.4)
            put(fx, x, at + (0 if kind == "bad" else k * 0.11), 0.2 if kind == "bad" else 0.15)
        if kind == "bad":
            put(fx, kick(0.3), at, 0.35)

# --- Mix ---
def curve(points):
    """Gain over time, straight lines between (second, gain)."""
    xs, ys = zip(*points)
    return np.interp(np.arange(N) / SR, xs, ys)


duck = np.ones(N)  # everything soft dips on each kick
for k in kicks:
    i = int(k * SR)
    d = time(0.3)
    duck[i : i + len(d)] = np.minimum(duck[i : i + len(d)], 0.35 + 0.65 * (d / 0.3) ** 0.8)

pads = filt(filt(pads, 2000), 160, "high")
arps = filt(arps, 300, "high") * 2
chords *= 1.5
lead *= 1.7
drums = drums + 1.1 * filt(drums, 1000, "high")
delay = np.zeros_like(arps)
src = arps + 0.8 * lead
for k in range(1, 5):  # an echo that jumps left and right
    shift = int(k * BEAT * 0.75 * SR)
    delay[:, shift:] += (src if k % 2 == 0 else src[::-1])[:, : N - shift] * 0.45**k
soft = pads * 0.75 + chords + arps + lead + delay * 0.7
music = soft * duck + 0.62 * low * np.clip(duck * 1.1, 0, 1)

t_ir = time(2.4)
ir = rng.standard_normal((2, len(t_ir))) * np.exp(-t_ir / 0.5) * np.minimum(1, t_ir / 0.015)
ir = filt(filt(ir, 5500), 250, "high")
ir /= np.sqrt((ir**2).sum(axis=1, keepdims=True))
send = soft * 0.5 + fx * 0.3 + filt(drums, 900, "high") * 0.15
wet = np.stack([fftconvolve(send[c], ir[c])[:N] for c in range(2)])
music = music + drums + wet * 0.5

def by_scene(field, ramp):
    """A value per kind of scene. It slides from one scene to the next: `ramp` seconds, half of it before the cut."""
    pts = [(0, KINDS[SCENES[0][1]][field])]
    for (_, a), (at, b) in zip(SCENES, SCENES[1:]):
        pts += [(at - ramp / 2, KINDS[a][field]), (at + ramp / 2, KINDS[b][field])]
    return curve(pts + [(END + 1, KINDS[SCENES[-1][1]][field])])


def loudness(x, sec):
    """RMS over the `sec` seconds around each sample."""
    w = int(sec * SR)
    total = np.cumsum(np.pad((x**2).mean(axis=0), (w // 2 + 1, w - w // 2 - 1), "edge"))
    total = np.concatenate([[0], total])
    return np.sqrt(np.maximum(total[w : w + N] - total[:N], 0) / w) + 1e-9


m = by_scene(2, BAR)
music = music * (1 - m) + filt(music, 650) * m * 1.25
# Hold each scene near its own level, whatever plays in it, so no cut makes the music jump.
ride = 10 ** (by_scene(1, BAR) / 20) / loudness(music, BAR)
ride[int((CLOSE + BAR) * SR) :] = ride[int((CLOSE + BAR) * SR)]
music *= ride * 0.16
music *= curve([(0, 0), (0.4, 1), *([(BLOCK - 0.15, 1), (BLOCK, 0.6), (BLOCK + 0.25, 0.6), (BLOCK + 1.2, 1)] if BLOCK else []), (END - 2.5, 0.9), (END - 0.1, 0), (END + 1, 0)])

mix = filt(music + fx * 1.5, 30, "high")
mix = mix + 0.6 * filt(mix, 2200, "high", 1)
mix = np.tanh(mix / np.abs(mix).max() * 1.7)
mix = mix[:, : int(END * SR)] / np.abs(mix).max() * 0.89
wavfile.write(OUT / "soundtrack.wav", SR, (mix.T * 32767).astype(np.int16))

# Check: no cut makes the sound jump. Each beat and a half against the one before, from the logo (a clip: from the second scene) to the last screen.
step = 1.5 * BEAT
at = np.arange(next((t for t, kind in SCENES if kind == "lift"), SCENES[1][0]) + step, CLOSE - step, step)
level = [20 * np.log10(np.sqrt((mix[:, int(t * SR) : int((t + step) * SR)] ** 2).mean())) for t in at]
jumps = sorted(((abs(b - a), t) for a, b, t in zip(level, level[1:], at[1:])), reverse=True)
print("Largest level steps:", ", ".join(f"{d:.1f} dB at {t:.1f} s" for d, t in jumps[:5]))
assert jumps[0][0] < 4.5, "The sound jumps. Change that scene's kind or its level in KINDS."
