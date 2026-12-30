# JEND launch film

A 52-second, 1920×1080 launch video built with HyperFrames 0.10.82.

```bash
python3 tools/sfx.py      # effect placement -> sfx.json
python3 tools/music.py    # arrange and duck the music -> assets/music.wav
python3 tools/build.py    # -> index.html
npx hyperframes@0.10.82 render -q delivery -o jend-launch.mp4
```

`tools/music.py` needs numpy, scipy and soundfile. Edit `film.js` for motion, `film.css` for layout and `tools/build.py` for copy and voice timing. `index.html` and `sfx.json` are generated.

## Replacing the narrator

Record each line in `captions.srt` and save it over `assets/voice/01.wav` to `18.wav`. Keep each take close to the length listed under `LEN` in `tools/build.py`, or update `LEN`, then run the commands above.

## Sources

- The lake is JEND's own `Landscape` artwork, and the product screens are captures of real local transfers. Waiting time is cut.
- Voice: Kokoro (`af_heart`), synthetic.
- Music: `assets/src/music-take.wav`, generated with `facebook/musicgen-small`. The model weights are licensed CC-BY-NC 4.0, so check that this suits your use or replace the track.
- Effects: the library bundled with HyperFrames.
- Raccoon photo: SciPy's public-domain sample image.
