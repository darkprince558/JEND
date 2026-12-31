#!/usr/bin/env python3
"""Places each effect so its first strong transient lands one frame after its picture. Writes sfx.json."""
import json, pathlib
ON = {'click':.05,'click-soft':.05,'key-press':.07,'pop':.115,'whoosh':.125,'whoosh-short':.125,'whoosh-cinematic':2.225,'impact-bass-1':.05,'impact-bass-2':.025,'riser':3.47,'sparkle':.025,'error':.605}
LEN = {'click':.31,'click-soft':.31,'key-press':.36,'pop':.5,'whoosh':.45,'whoosh-short':.45,'whoosh-cinematic':1.2,'impact-bass-1':1.4,'impact-bass-2':1.9,'riser':2.6,'sparkle':1.4,'error':.7}
out = []
# trims that sit each family under the voice (measured on the draft mix)
TRIM = {'impact-bass-1':.36,'impact-bass-2':.42,'whoosh':.55,'whoosh-short':.6,'pop':.5,'riser':.5,'click':.55,'click-soft':.55,'key-press':.7}
def fx(n, t, v, lead=.05):
    t += .033; ms = max(0, ON[n]-lead); start = max(0, t-(ON[n]-ms)); out.append([n, round(start,3), LEN[n], round(ms,3), round(v*TRIM.get(n,1),3), .12])
W = .16
fx('impact-bass-1', .34, .22)                                   # file lands
for t in (1.85, 3.2): fx('whoosh', t, W)                        # pan, pull back
fx('whoosh-short', 3.75, .10); fx('pop', 4.3, .22)             # mail, tag
for t in (5.24, 6.58, 8.61): fx('impact-bass-1', t, .10)        # splashes
fx('whoosh-short', 5.5, .11); fx('pop', 7.0, .16); fx('error', 7.36, .55)
fx('riser', 9.72, .13, 2.3)                                     # one riser into the logo
fx('whoosh', 9.25, .2); fx('impact-bass-2', 9.8, .33)
fx('whoosh-short', 10.95, .09); fx('pop', 12.2, .22); fx('click', 13.0, .5)
fx('whoosh', 14.5, W)
for i in range(1, 17): fx('key-press' if i % 3 else 'click-soft', 15.12+i*.075, .75 if i % 3 else .16)
fx('click', 16.92, .5); fx('sparkle', 18.02, .12); fx('click', 18.8, .5)
fx('whoosh-short', 19.25, .12); fx('impact-bass-1', 19.65, .16); fx('impact-bass-1', 20.55, .16)
fx('whoosh', 21.95, .13); fx('click-soft', 24.22, .5); fx('pop', 25.22, .2); fx('whoosh-short', 25.5, .13); fx('pop', 25.88, .2); fx('click', 26.78, .5)
fx('whoosh', 27.98, .13); fx('impact-bass-1', 28.42, .26); fx('impact-bass-1', 28.87, .18); fx('click', 30.66, .5)
fx('impact-bass-1', 32.36, .14); fx('whoosh', 32.85, .2)
fx('whoosh-short', 33.2, .08); fx('key-press', 34.12, .9); fx('pop', 35.02, .2); fx('whoosh-short', 36.15, .1)
fx('click', 37.78, .5); fx('pop', 38.2, .14); fx('pop', 38.5, .14); fx('pop', 39.12, .2); fx('pop', 39.95, .2); fx('click-soft', 40.75, .35); fx('click', 41.4, .4)
fx('whoosh', 42.0, .13); fx('whoosh', 44.35, W); fx('whoosh-short', 45.5, .11); fx('whoosh', 45.95, .18)
fx('impact-bass-2', 46.28, .24); fx('sparkle', 46.3, .1); fx('impact-bass-1', 47.06, .24); fx('pop', 48.14, .22)
(pathlib.Path(__file__).resolve().parent.parent / 'sfx.json').write_text(json.dumps(sorted(out, key=lambda x: x[1]), indent=0))
