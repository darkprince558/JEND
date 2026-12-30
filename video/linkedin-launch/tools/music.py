#!/usr/bin/env python3
"""Arranges the generated take to the picture and ducks it under the voice. Needs numpy, scipy, soundfile."""
import pathlib, re, numpy as np, soundfile as sf
from scipy.signal import butter, sosfilt, sosfiltfilt, resample_poly, stft
R = pathlib.Path(__file__).resolve().parent.parent
a, r = sf.read(R / 'assets/src/music-take.wav'); a = resample_poly(a, 3, 2); r = 48000
BPM, HIT, END = 112.0, 9.83, 52.0; beat = 60 / BPM; bar = 4 * beat
bp = lambda x, lo, hi: sosfiltfilt(butter(4, [lo, hi], 'bandpass', fs=r, output='sos'), x)
# beat phase from broadband onsets, bar phase from where the bass changes most
F, T, Z = stft(a, r, nperseg=2048, noverlap=2048 - 480); M = np.log1p(50 * np.abs(Z)); on = np.maximum(0, np.diff(M, axis=1)).sum(0); t = T[1:]
ph = np.arange(0, beat, .005); sc = [np.interp(np.arange(p, t[-1], beat), t, on).sum() for p in ph]; p0 = ph[int(np.argmax(sc))]
low = (F > 35) & (F < 300); ch = []
for k in range(4):
    s = 0
    for d in np.arange(p0 + k * beat + bar, t[-1] - beat, bar):
        A = M[low][:, (T > d - beat) & (T < d)].mean(1); B = M[low][:, (T > d) & (T < d + beat)].mean(1); s += np.abs(A - B).sum()
    ch.append(s)
start = p0 + int(np.argmax(ch)) * beat
n_bars = int((len(a) / r - start - .05) // bar); loop = n_bars // 4 * 4
print(f'beat phase {p0:.3f}s, bar scores {np.round(ch,1)}, downbeat {start:.3f}s, {n_bars} whole bars, looping {loop}')
N = int(END * r); X = np.zeros(N + r); fade = int(.02 * r); seg = a[int((start - .02) * r):int((start + loop * bar) * r) + fade].copy()
w = np.ones(len(seg)); w[:fade] = np.linspace(0, 1, fade); w[-fade:] = np.linspace(1, 0, fade); seg *= w
at = HIT - loop * bar
while at < END:
    i = int((at - .02) * r); s = seg[max(0, -i):]; i = max(0, i); s = s[:len(X) - i]; X[i:i + len(s)] += s; at += loop * bar
X = X[:N]; X = sosfilt(butter(2, 38, 'highpass', fs=r, output='sos'), X); tt = np.arange(N) / r
muffled = sosfiltfilt(butter(2, 420, 'lowpass', fs=r, output='sos'), X); mid = sosfiltfilt(butter(2, 1400, 'lowpass', fs=r, output='sos'), X)
I = lambda ts, vs: np.interp(tt, ts, vs)
full = I([9.80, 9.83, 41.9, 42.4, 46.2, 46.26, 52], [0, 1, 1, 0, 0, 1, 1])
m = I([0, .5, 9.0, 9.35, 41.9, 42.4, 44.2, 45.4, 46.0, 46.26], [0, .8, .8, 0, 0, .8, .6, 0, 0, 0])
md = I([42.4, 44.2, 45.4, 45.95, 46.2], [0, .4, .8, .8, 0])
Y = X * full + muffled * m * 1.15 + mid * md
# voice ducking
src = (R / 'tools/build.py').read_text(); VO = eval(re.search(r'^VO = (\{.*\})', src, re.M)[1]); LEN = eval(re.search(r'^LEN = (\{.*\})', src, re.M)[1])
duck = np.zeros(N)
for k in VO: duck[int((VO[k] - .08) * r):int((VO[k] + LEN[k] + .12) * r)] = 1
env = np.zeros(N); c = 0.
step = 48
for i in range(0, N, step):
    c += (duck[i] - c) * (1 - np.exp(-step / r / (.05 if duck[i] > c else .28))); env[i:i + step] = c
Y *= 10 ** (-7.5 * env / 20) * I([0, 50.0, 51.95], [1, 1, 0]) ** 1.5
# a little width above 500 Hz, mono below so phones keep the bass
hi = sosfiltfilt(butter(2, 500, 'highpass', fs=r, output='sos'), Y); d = int(.011 * r); side = .32 * (np.r_[np.zeros(d), hi[:-d]])
out = np.stack([Y + side, Y - side], 1) * 1.12
out = np.where(np.abs(out) > .6, np.sign(out) * (.6 + .3 * np.tanh((np.abs(out) - .6) / .3)), out)  # soft knee
print('peak', np.abs(out).max()); sf.write(R / 'assets/music.wav', out, r, subtype='PCM_16')
