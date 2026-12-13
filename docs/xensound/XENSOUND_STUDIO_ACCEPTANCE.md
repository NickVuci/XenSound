# XenSound Studio — acceptance record (release candidate)

Status: **release candidate, awaiting owner review.** Automated gates below ran in Chromium on this branch. Firefox and WebKit run in CI (nightly, full and release-candidate scopes). Owner listening and physical-device acceptance are **open** (§9).

Baseline: `master` `c45462f` (B.07.7 rhythm lanes). Branch: `claude/modest-fermat-6u4iux`.

| Commit | Content |
|---|---|
| `75b3b29` | Hybrid voice DSP core and host-independent PCM harness |
| `04bf8ac` | `xs-hybrid` AudioWorklet engine registration |
| `48641c9` | Per-instrument effects rack and playback timing (D-037, D-038) |
| `ed249f2` | Factory bank with browser loudness calibration (D-040) |
| `596a9cb` | Instrument panel: Browse, Play, Edit, Library (D-041, D-042) |
| `3b6af6f` | Composition projects and Testing Centre cases |

## 1. What was built

**Engine `xs.hybrid@1`** (opt-in; the basic oscillator stays the default for new documents). One AudioWorkletNode per voice runs a kernel that is also run, unchanged, by a Node PCM harness (`hybrid/kernel.mjs`).

- Two source slots, each off, wavetable, additive or 4-operator phase modulation, plus a sub oscillator (sine, triangle, square; 1 or 2 octaves down, labelled *octave*) and white or pink noise.
- Wavetables: 19 catalogue tables (classic, pulse, sync, vowel, choir, formant, metallic, glass, ring, evolving, walk, organ, reed, brass, strings, bass, digital, fold, soft square) and custom cycles (≤ 8 frames, ≤ 8192 samples, bounded 1 MiB WAV import). Frame morphing, band-limited mip levels (Lagrange 4-point reads, 16× oversampled for ≤ 128 harmonics, 8× above), live tilt and odd/even balance, unison 1–4 with detune and width.
- Additive: ≤ 32 partials as exact ratios (exact interval provenance) or cents, optional second spectrum and morph, live tilt.
- PM: 8 algorithms with bounded feedback and optional 2× oversampling.
- Filter: off, low-pass, band-pass, high-pass, key tracking to actual Hz with a tracking reference, envelope amount; oversampled drive.
- Envelopes: amp, filter and mod, each with attack, decay and release curves.
- Modulation: 4 named macros, 2 LFOs (voice or global, free or tempo-synced), seeded sample-and-hold, velocity, key and per-voice random; up to 16 routes with natural, bipolar or unipolar polarity. Precedence: base value + routes → clamp → workstation expression lanes (`pitch.offset`, `filter.cutoff`, `fm.index`).
- f₀(t) is the event's pitch curve (D-009): every source sounds f₀ · ratio · 2^(cents/1200); phase is continuous along glides. Pitch offsets are labelled as offsets from the note; ratio controls offer ± 1 period from the active tonal rail (or an octave when the rail has none) and exact ratio entry.
- Per-instance effects: drive, chorus, tempo-aware stereo ping-pong delay, convolution reverb, trim (D-038).
- Seek restores envelope stage, modulation age, LFO and sample-and-hold state (D-037). Cost is preflighted per voice before admission (D-013); tails are bounded (≤ 30 s).

**Factory bank** (`hybrid/bank.mjs`): Init, 12 reference patches and 80 originals in 8 families, each with a stable ID, description, tags, 4 named macros, register, preview phrase and chord, cost rating and calibrated level.

**Instrument panel**: one **Instrument** button. Browse (search, family filter, Favorites, Recent, My patches; listbox with arrow keys, Enter to choose, Space or **Play highlighted** to audition; auto-audition off by default). Play (name, favourite, 4 macros, output level, A/B, Init, Edit, cost and voice headroom). Edit (Sources → Filter → Effects overview plus Modulation; waveform and harmonic views, cycle editor, partial table with measured-vs-target spectrum, PM diagram, modulation matrix with click/tap route picker and depth shown at each destination). Library (Save As, overwrite, rename, duplicate, delete, `xs-patch-1` export and import, protected draft). Sticky bar: preview material (single note, chord, glissando over one period, phrase, selected events), Preview, Stop, Apply and Set project default with event counts. Applying an edited shared instrument offers **Update shared instrument** or **Apply to selection as new instance**; mixed selections read *Mixed instruments (n)*.

## 2. Automated gates (Chromium, this branch)

| Gate | Command | Result |
|---|---|---|
| Engine unit tests (definition, validation, cost, tables, WAV, pitch, alias, determinism, robustness, glide, release, seek, precedence, tempo sync, S&H, bank, provenance, tilt) | `node --test packages/xen-audio/tests/hybrid.test.mjs` | 19/19 pass |
| xen-audio package suite | `npm --prefix packages/xen-audio test` | 83/83 pass |
| Workstation unit suite (includes library, sound playback timing, evaluation catalogue) | `node --test 'apps/workstation/tests/*.test.mjs'` | 161/161 pass |
| CI plan | `node --test scripts/ci-plan.test.mjs` | 10/10 pass |
| Worklet = harness, glide, seek, expression, effects, cost | `node packages/xen-audio/tests/render-hybrid.mjs` | all PASS (table below) |
| Bank calibration check | `node packages/xen-audio/tests/calibrate-hybrid.mjs` | verified |
| Sound UI flow, Instrument panel at 360 and 1280 px, Studio projects | `node apps/workstation/tests/instrument-browser.mjs` | PASS |
| Testing Centre browser flow | `verifyEvaluation` from `tests/evaluation-browser.mjs`, called on its own | PASS |
| Portable build (file:// worklets), panel, Studio projects, offline flows | `npm run release:workstation`; `node apps/workstation/tests/portable.mjs` | PASS |
| Existing XenSound PCM regression after the shell changes | `node packages/xen-audio/tests/render-xensound.mjs` | 67 PASS (run after `48641c9`) |

The full workstation browser suite (`tests/browser.mjs`) and the Firefox/WebKit runs were **not** run locally (policy: CI).

`render-hybrid.mjs` (Chromium 158, 48 kHz offline):

| Check | Measured | Bound |
|---|---|---|
| Worklet vs harness, wavetable / additive + PM / modulated / stereo unison | −117.9 / −124.4 / −122.2 / −121.2 dB | ≤ −60 dB |
| Glide end pitch; geometric midpoint at half time | 7·10⁻⁷ c; −1.05 c | 0.1 c; 2 c |
| Largest sample step on a glide vs the sine slope bound | 0.0069113 vs 0.0069107 | ≤ bound (+ float rounding) |
| Seek 0.8 s into a note vs uninterrupted | 0 dB (control without timing: −9.7 dB) | ≤ 0.1 dB |
| `pitch.offset` lane after modulation | 3·10⁻⁷ c | 0.1 c |
| Delay ½ beat at 120 BPM: echo vs dry | +0.03 dB, silent gap | ± 1 dB |
| Effects rack budget while live / after its tail | 11.4 / 0 OVE | released |
| Reverb tail at +0.6 s | −31.5 dB | ≈ −30 dB |
| Trim 0.5 | −6.0206 dB | exact |

Aliasing (`hybrid.test.mjs`, frozen grid of every catalogue table at positions 0 and 1, 55/880/3520 Hz): all below −60 dBc out-of-model energy; the worst measured during development was −75.6 dBc (metallic table, after the Lagrange/oversampling change).

## 3. Calibration (D-040)

Measured in Chromium (`calibrate-hybrid.mjs --write`; checked again on this branch): 91 loudness-bound patches within 0.25 LU of −23 LUFS; 2 peak-bound patches (`xss.keys-clav` −23.73 LUFS, `xss.pluck-short` −23.18 LUFS, both at −1.00 dBTP); worst chord/phrase preview true peak −1.22 dBTP among loudness-bound patches. CI repeats the check in Firefox and WebKit; a difference there would show as a failed check, not a silent change.

## 4. Cost

Per-voice cost is a preflight bound in OVE (1 OVE ≈ one basic oscillator voice; budget 512, D-013). Effects are charged once per live rack.

| Family | Patches | Voice cost (OVE) | Largest effects rack (OVE) | Ratings |
|---|---|---|---|---|
| Init | 1 | 6.4 | 0 | light |
| Reference | 12 | 7.9–19.3 | 47.2 | light, moderate, heavy |
| Bass | 10 | 10.8–22.3 | 0 | moderate, heavy |
| Keys and mallets | 10 | 8.4–22.3 | 36.4 | moderate, heavy |
| Leads | 10 | 6.8–18.4 | 32.8 | light, moderate, heavy |
| Pads and textures | 12 | 6.8–19.5 | 81.4 | light, moderate, heavy |
| Plucks and bells | 10 | 10.1–17.3 | 54.4 | moderate, heavy |
| Brass, strings and reeds | 8 | 7.8–18.3 | 48.4 | light, moderate, heavy |
| Rhythm and effects | 8 | 9.8–19.4 | 45.4 | moderate, heavy |
| Xen reference | 12 | 7.8–19.3 | 54.4 | light, moderate, heavy |

Real-time headroom (informational, container CPU, D-015): 24 default voices (153.6 OVE) render at 8.4 % of real time; 24 heavy voices (1084 OVE, above the default budget) at 50.2 %. These are not user-hardware claims; physical-device measurements are open (§9).

Portable workstation size: 1 116 039 bytes at `c45462f` → 1 378 145 bytes (+262 106).

## 5. Composition projects and Testing Centre

`apps/workstation/tests/generate-studio-projects.mjs` writes four pieces (also in the candidate artifact, `dist/xensound-studio-projects`):

| Project | Content |
|---|---|
| `studio-01-22edo-mos` | 22edo seven-note MOS melody (steps 3 3 3 4 3 3 3) over bass and pad |
| `studio-02-ji-comparison` | 4:5:6, 4:5:6:7 and 3:4:5 on otonal JI partials, then the same chords in 12edo |
| `studio-03-13edt-glides` | 13edt (tritave) glides through the Bohlen–Pierce clarinet, pad and pluck run |
| `studio-04-variable-tempo` | Accelerando 80→140 BPM then 100 BPM; tempo-synced delay, global LFO, sample-and-hold |

Each loads, saves its `sound` section unchanged and plays from 2.5 s without errors (served and portable, Chromium). Testing Centre adds **STUDIO-APPLY** (objective: choose, tweak a macro, apply, play, stop), **STUDIO-EDIT**, **STUDIO-SHARED**, **STUDIO-MOBILE** (manual) and **LISTEN-STUDIO** (listening).

Audition clips: the panel's previews render the patch's own register, chord and phrase live through the same engine as playback; no audio files are committed (D-012).

## 6. Persistence and older builds

No project schema change (D-039). The baseline build `c45462f`, run with its own document code against the four Studio projects:

| Project | Loads | Re-save byte-identical | Reported unavailable |
|---|---|---|---|
| studio-01-22edo-mos | yes | yes | 3 instruments (`xs.hybrid@1`) |
| studio-02-ji-comparison | yes | yes | 2 instruments |
| studio-03-13edt-glides | yes | yes | 3 instruments |
| studio-04-variable-tempo | yes | yes | 3 instruments |

Events whose instrument is unavailable play with the project default or the basic oscillator, and the workstation's loss banner offers *Use default for affected events*. The repeatable test is `sound-document.test.mjs` ("an instrument whose definition this build lacks is kept verbatim …").

## 7. Accessibility

Tabs follow the ARIA tab pattern (arrow keys, Home, End); the preset list is a listbox with `aria-activedescendant`; every route and partial field has a name; the PM diagram and canvases have text alternatives; the cycle editor works with arrow keys. The panel test asserts no visible button, select or list option under 44 px and no horizontal overflow at 360 px. Screen-reader and physical touch checks are open (§9).

## 8. Known limitations

- Cost models are Chromium-measured; three-engine CI cost measurements of `xs.hybrid` have not been reviewed yet.
- Tempo-synced LFO, sample-and-hold and delay follow the tempo map sampled every 0.1 s (exact for constant tempo); the delay time is fixed per rack at its first note.
- The measured-vs-target spectrum view bypasses filter, drive and effects and reads partial levels from a single Blackman–Harris window.
- WAV import reads PCM and float WAV only, ≤ 1 MiB.
- Sample (`xs.sample`) previews from the panel are limited to the reference tone; other sample instruments preview from Properties › Advanced sound.

## 9. Open owner checklist (not performed)

- [ ] Listening: LISTEN-STUDIO across all families and the four projects at a fixed volume; flag loudness outliers, clicks, aliasing, stuck tails, tempo drift.
- [ ] Physical devices: desktop Safari, iPhone Safari, Android Chrome — panel sheet, touch targets, audition latency, CPU headroom (`STUDIO-MOBILE`, `DEVICE-DELIVERY`).
- [ ] Screen reader pass of the panel.
- [ ] Review of D-037 to D-042.
- [ ] Firefox and WebKit CI results for `render-hybrid` and `calibrate-hybrid`.
