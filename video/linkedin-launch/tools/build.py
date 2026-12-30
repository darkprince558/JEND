#!/usr/bin/env python3
"""Writes index.html from ui.json (captured UI geometry), the cue list and film.js."""
import json, pathlib
R = pathlib.Path(__file__).resolve().parent.parent
M = json.loads((R / 'ui.json').read_text())
DUR = 52
def shot(n, pre=''):
    x, y, w, h = M[n]
    return f'<img class="st" id="{pre}{n}" src="assets/ui/{n}.webp" alt="" style="left:{x}px;top:{y}px;width:{w}px;height:{h}px">'
def shots(ns): return '\n        '.join(shot(n) for n in ns.split())
def px(n, w, h, k, extra='', id=None):
    return f'<img class="px" id="{id or n}" src="assets/world/{n}.png" alt="" style="width:{w*k}px;height:{h*k}px;{extra}">'
layers = ''.join(f'''
      <div class="ly" id="L{l}"><img class="px" src="assets/world/day-{l}.png" alt=""><img class="px nt" src="assets/world/night-{l}.png" alt=""></div>'''
      for l in 'sky sun cloud ridge lake shore front'.split())
VO = {1:.35,2:1.95,3:3.5,4:5.35,5:6.65,6:8.75,7:11.3,8:14.55,9:17.75,10:19.5,11:22.3,12:23.9,13:28.35,14:33.25,15:36.5,16:42.5,17:45.6,18:47.3}
LEN = {1:1.08,2:.94,3:1.49,4:.98,5:1.52,6:1.35,7:2.24,8:1.88,9:.75,10:2.08,11:1.31,12:3.51,13:4.22,14:1.97,15:4.2,16:2.65,17:.9,18:1.81}
# captions only where the picture does not already carry the line in large type
CAP = [(3.5,1.7,'So you email it to yourself.'),(5.35,1.15,'Dig out a cable.'),(6.65,1.75,'Or make yet another account.'),(8.6,.98,'Or… you just'),
 (11.3,1.15,'Drop it in your browser,'),(12.45,1.7,'and you get a code.'),(14.75,1.75,'Type that code on the other device,'),
 (22.3,1.45,'Got a photo on your phone?'),(23.9,.95,'Scan once,'),(24.85,.75,'hit send,'),(25.6,1.05,'and it’s on your laptop,'),(26.65,1.25,'ready to paste.'),
 (28.35,1.45,'Stuck on strict Wi-Fi?'),(29.85,1.35,'Send an encrypted link'),(31.2,1.45,'that only opens once.'),
 (33.25,1.2,'Live in the terminal?'),(34.45,1.45,'So does Jend.'),
 (36.5,1.4,'And when it’s the whole team,'),(37.95,1.1,'open a tunnel,'),(39.05,1.95,'and let everyone drop files in.')]
SFX = json.loads((R / 'sfx.json').read_text()) if (R / 'sfx.json').exists() else []
aud = ''.join(f'\n    <audio id="vo{i:02d}" src="assets/voice/{i:02d}.wav" data-start="{t}" data-duration="{LEN[i]}" data-track-index="20" data-volume="1"></audio>' for i, t in VO.items())
aud += ''.join(f'\n    <audio id="fx{i:02d}" src="assets/sfx/{n}.mp3" data-start="{t}" data-duration="{d}" data-media-start="{ms}" data-fade-out="{fo}" data-track-index="{21+i%6}" data-volume="{v}"></audio>' for i, (n, t, d, ms, v, fo) in enumerate(SFX))
if (R / 'assets/music.wav').exists():
    aud += f'\n    <audio id="music" src="assets/music.wav" data-start="0" data-duration="{DUR}" data-track-index="30" data-volume="1"></audio>'
caps = ''.join(f'\n    <div class="clip cap" data-track-kind="captions" id="cap{i:02d}" data-start="{t}" data-duration="{d}" data-track-index="10"><span>{x}</span></div>' for i, (t, d, x) in enumerate(CAP))
html = f'''<!doctype html>
<html lang="en" data-resolution="landscape">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=1920, height=1080">
<title>JEND launch film</title>
<script src="assets/gsap.min.js"></script>
<style>
{(R/'film.css').read_text()}</style>
</head>
<body>
  <div id="root" data-composition-id="main" data-start="0" data-duration="{DUR}" data-width="1920" data-height="1080" data-fps="30">
    <div class="clip" id="world" data-start="0" data-duration="{DUR}" data-track-index="0">{layers}
      <div class="ly" id="stage">
        <div id="water">
          <div class="prop" id="pmail">{px('mail',56,38,8)}<b class="tag">File too large</b></div>
          <div class="prop" id="pcable"><i id="wire"></i>{px('plug',44,22,6)}</div>
          <div class="prop" id="pform"><h4>Create account</h4><p>Password</p><div class="field">••••••••</div><em>Must contain a haiku.</em><b class="go">Sign up</b></div>
        </div>
        {px('splash0',60,26,6,id='spA',extra='left:1200px;top:930px')}{px('splash1',60,26,6,id='spB',extra='left:1200px;top:930px')}{px('splash2',60,26,6,id='spC',extra='left:1200px;top:930px')}{px('splash3',60,26,6,id='spD',extra='left:1200px;top:930px')}
        {px('laptop',64,44,6,'left:1938px;top:936px')}{px('laptop_happy',64,44,6,'left:1938px;top:936px')}
        <div id="hero">{px('file',34,42,6)}{px('file_sad',34,42,6)}</div>
      </div>
    </div>

    <div class="clip word" id="w_here" data-start="0" data-duration="3.1" data-track-index="1"><small>Your file is</small><strong>here.</strong></div>
    <div class="clip word" id="w_there" data-start="1.7" data-duration="1.6" data-track-index="2"><small>You need it</small><strong>there.</strong></div>

    <div class="clip" id="s_app" data-start="10.6" data-duration="4.3" data-track-index="3">
      <div class="view" id="v_app">
        {shots('nav_day send0 send_drag send_file send_code')}
      </div>
    </div>
    <div class="clip" id="s_con" data-start="14.3" data-duration="5.5" data-track-index="4">
      <strong class="big" id="b_there">there.</strong>
      <div class="view" id="v_con"><div id="device">
        {shots('con0 con_join con_ready')}
        {shots(' '.join(f'type{i:02d}' for i in range(1,17)))}
        {shots(' '.join(f'p{i:02d}' for i in range(14)))}
      </div></div>
    </div>
    <div class="clip" id="s_no" data-start="19.3" data-duration="2.9" data-track-index="5">
      <strong class="big" id="no1">No account.</strong><strong class="big" id="no2">Nothing to install.</strong>
    </div>
    <div class="clip" id="s_ph" data-start="21.9" data-duration="6.4" data-track-index="3">
      <div class="view" id="v_lap">{shots('lap_qr lap_conn lap_photo lap_copied')}</div>
      <div id="phone"><div id="glass"><img class="st" id="gal" src="assets/ui/photo.webp" alt=""><div id="v_ph">{shots('ph0 ph1 ph2')}</div><i id="flash"></i></div></div>
      <i id="tap"></i>
      <img id="fly" src="assets/ui/photo.webp" alt="">
    </div>
    <div class="clip" id="s_wall" data-start="28" data-duration="5.4" data-track-index="4">
      <div id="wallT"></div><div id="wallB"></div><strong class="big" id="b_wifi">strict wi-fi</strong>
      <div class="view" id="v_https">{shots('https0 https1')}</div>
    </div>
    <div class="clip" id="s_term" data-start="32.8" data-duration="3.7" data-track-index="5">
      <div class="term" id="t1"><header>jend send final_FINAL_v7.pdf</header><img class="st" id="ta0" src="assets/term/a0.png" alt=""><img class="st" id="ta9" src="assets/term/a9.png" alt=""></div>
      <div class="term" id="t2"><header>jend receive</header><img class="st" id="tb0" src="assets/term/b0.png" alt="">{''.join(f'<img class="st" id="bp{i:02d}" src="assets/term/bp{i:02d}.png" alt="">' for i in range(1,11))}<img class="st" id="tb9" src="assets/term/b9.png" alt=""></div>
    </div>
    <div class="clip" id="s_tun" data-start="36.1" data-duration="6.2" data-track-index="3">
      <div class="view" id="v_tun">{shots('tun0 tun_g0 tun_g1 tun_g2 tun_a tun_b tun_c tun_d tun_e tun_f')}</div>
      <img class="mini" id="m1" src="assets/ui/dart.webp" alt=""><img class="mini" id="m2" src="assets/ui/dart.webp" alt="">
    </div>
    <div class="clip word" id="w_here2" data-start="42.4" data-duration="2.4" data-track-index="1"><small>Next time your file is</small><strong>here.</strong></div>
    <div class="clip word" id="w_there2" data-start="44.2" data-duration="1.4" data-track-index="2"><small>and you need it</small><strong>there.</strong></div>

    <div class="clip" id="s_badge" data-start="9.3" data-duration="2" data-track-index="6"><img class="badge" id="badge1" src="assets/ui/badge_day.webp" alt="JEND"></div>
    <div class="clip" id="s_end" data-start="46.6" data-duration="{DUR-46.6:.1f}" data-track-index="6"><img class="badge" id="badge2" src="assets/ui/badge_day.webp" alt="JEND"><strong class="big" id="url">jend.app</strong></div>
    <div class="clip" id="air" data-start="0" data-duration="{DUR}" data-track-index="7">
      <img id="dart" src="assets/ui/dart.webp" alt="">
      {px('cursor',12,18,5,id='cur')}
    </div>{caps}{aud}
  </div>
  <script>
{(R/'film.js').read_text()}  </script>
</body>
</html>
'''
(R / 'index.html').write_text(html)
