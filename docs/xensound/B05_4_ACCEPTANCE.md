# B.05.4 — Frequency and phase modulation: acceptance record

Status: **Implemented; CI verified in Chromium, Firefox and WebKit** (commit `057cdc1`, run 47551200104; history in [PROGRESS](PROGRESS.md#verification-log)). Listening and physical devices: **not performed.** Commit `07c6e5c`. Decision: D-028.

## 1. What was built

| Part | Where | Semantics |
|---|---|---|
| `xs.fm@1` | `xensound/definitions.mjs`, `xensound/engines/operators.mjs` | Four sine operators on native nodes. Operator k runs at f0(t)·ratio_k + offsetHz_k. A modulator adds `index · f_mod(t) · y_mod(t)` Hz to the target's frequency (true FM: index I = Δf / f_mod). Algorithms: `2>1`, `3>2>1`, `4>3>2>1`, `2+3>1`, `2+3+4>1`, `2>1,4>3`, `1+2+3+4` |
| Index along glides | `index.tracking` | `tracked` (default): the depth gain follows the modulator's own trajectory, so I is constant; `fixed-hz`: the depth stays at its onset value in Hz (the index falls as the pitch rises), offered for comparison and classic behaviour |
| `xs.pm@1` | AudioWorklet `xs-pm-operators` | Phase modulation: modulator output × index (radians) added to the target's phase; per-operator self-feedback (mean of the two previous outputs). Index is constant along any glide by construction |
| Bias | `opN.bias` | DC added to a modulator's output before the index. FM: a constant frequency shift of bias·I·f_mod Hz. PM: a constant phase shift, no frequency change |
| Nominal pitch | all | The carrier follows the nominal trajectory × ratio; no FM/PM parameter changes the event's `pitchCurve` (D-009). Carrier levels use the D-026 taper (aliasing guard) |
| Expression target | `fm.index` | Factor lane (1 = preset index) on every modulation path (FM depth gains; PM worklet `index` parameter) |
| Helpers | `carsonBandwidth(I, f_mod)`, `aliasFreeLimitHz(I, carrierRatio, modulatorRatio, fs)` | Carson's rule bandwidth and the highest nominal pitch whose Carson band stays below the taper end |
| Presets | FM bell (1 : 3.5, decaying index 4), PM keys (two 1:1 pairs; moved from FM, §5 and D-033), PM brass (feedback 0.9) | Calibrated (§3) |
| Lab | Spectral Studio, engine FM/PM | Algorithm, modulator ratio, index, tracking, PM feedback; measured spectrum against Bessel theory for `2>1`; curve from measured partials |

## 2. Exit criteria (Chromium PCM, `tests/render-xensound.mjs`)

| Criterion | Threshold | FM | PM |
|---|---|---|---|
| Bessel sidebands k ≤ 5 (fc 1000 Hz, fm 137 Hz, I = 2 and 1.2), levels relative to the first sideband | ±0.5 dB | worst 0.0006 dB | worst 0.00001 dB |
| Carrier at the nominal pitch | ≤ 0.1 c | −0.0020 c | −0.0020 c |
| Constant index through a glide (800 → 1200 Hz), J1/J0 before and after vs theory 0.749 dB | ±0.5 dB | tracked: 0.749 / 0.750 dB | 0.749 / 0.749 dB |
| Classic fixed depth changes the index | demonstration | fixed-hz: 0.749 → −4.81 dB | — |
| Bias semantics (bias 0.5, I = 0.001, f_mod 500 Hz) | FM 1000.25 Hz, PM 1000 Hz, ±0.02 Hz | 1000.2511 Hz | 999.9989 Hz |
| `fm.index` factor lane 2 (I 1.5 → 3), J1/J0 vs theory 2.304 dB | ±0.5 dB; carrier ≤ 0.1 c | 2.3035 dB | 2.3043 dB |
| Aliasing guard: carrier at 24 kHz | silent | peak 0 | — |
| PM feedback determinism | bit-identical; adds harmonics | — | identical; h2 −8.2 dB |
| Worklet from `file:` (Q3) | works or explicit unavailable state | n/a (native) | Portable studio Bessel check passes in Chromium, Firefox and WebKit (CI `057cdc1`) |

Determinism: FM uses native nodes (deterministic per engine); PM is computed in JavaScript (bit-identical renders verified).

## 3. Cost and loudness

Measured OVE, three-engine CI run 47547635333 (Chromium / Firefox / WebKit), with the model:

| Algorithm | FM measured | FM model | PM measured | PM model |
|---|---|---|---|---|
| 2>1 | 2.38 / 3.07 / 2.41 | 4.2 | 6.81 / 7.83 / 2.96 | 6.3 |
| 3>2>1 | 3.47 / 3.70 / 3.55 | 5.8 | 7.92 / 10.5 / 3.96 | 7.2 |
| 4>3>2>1 | 4.55 / 4.93 / 4.72 | 7.4 | 9.00 / 13.3 / 4.95 | 8.1 |
| 1+2+3+4 | 3.80 / 3.97 / 4.10 | 7.4 | 7.24 / 9.60 / 3.60 | 8.1 |

- The FM models bound every engine.
- The PM models (calibrated on the local Chromium run: 5.15–6.73) are exceeded by CI Chromium (up to 11 %) and by Firefox (up to 64 %). D-034 proposes raising them.

Presets (RMS vs reference, peak): FM bell `output.level` 1.8303 (−0.0001 dB, 0.256); PM keys 2.0971 (−0.0001 dB, 0.241); PM brass 1.9483 (−0.0001 dB, 0.271).

## 4. Aliasing limits per register

Sidebands extend to about the Carson bandwidth 2·(I + 1)·f_mod around the carrier. Carriers are tapered by D-026, but **modulation sidebands are not individually band-limited**: a sideband above Nyquist folds back. `aliasFreeLimitHz(I, rc, rm, fs)` gives the highest nominal pitch at which the Carson band stays below 0.45·fs; e.g. I = 2, rc = rm = 1 at 48 kHz: 21 600 / (1 + 3) = 5400 Hz nominal. Above that, FM/PM voices alias by design of the method; the studio shows the measured spectrum so the effect is visible. Index lanes increase the band accordingly.

## 5. Limitations

- FM feedback (self-modulation) is not offered on native nodes (a cycle needs a delay of at least one render quantum, which would make it sample-rate dependent); PM offers feedback.
- FM depth tracking follows the modulator's *nominal* trajectory. A `pitch.offset` lane or vibrato detunes every operator but not the depth in Hz, so the FM index varies inversely with the offset (±20 c vibrato: ±1.2 % index). PM is unaffected (index in radians). An `offsetHz` modulator keeps a fixed Hz term in its depth.
- **Finding: integer-ratio FM on native nodes is engine-dependent in level.** When sidebands of an integer-ratio design coincide (with each other, with folded negative-frequency sidebands, or with another pair's components), the sum depends on the modulator–carrier phase relation, and engines realise that relation differently. The first keys preset (two 1:1 FM pairs, calibrated in Chromium) measured −2.96 dB in Firefox while WebKit matched Chromium exactly. CI diagnostic at `acd3b57`, dB relative to the full design:

  | Variant | Chromium / WebKit | Firefox |
  |---|---|---|
  | pair 1 only | −0.634 | +0.429 |
  | pair 1 unmodulated | −1.207 | +1.782 |
  | pair 1 modulator ratio 1.37 (non-integer) | −1.210 | +1.787 |

  The absolute levels are the same in every engine once the pair is unmodulated or non-integer (−1.21 vs −2.96 + 1.78 = −1.18 dB). Only the integer-ratio modulated sum differs. A Chromium experiment reproduces swings of up to 3 dB by delaying the modulator by 17–128 frames, for every integer-ratio design tried.

  Resolution (D-033): the keys design moved to the PM worklet, where phases are computed by our code and are identical in every engine. The loudness assertion is unchanged. Native FM presets use non-integer ratios (the bell is 1 : 3.5). The FM engine itself still offers integer ratios; their level can differ between engines by a few dB, and the studio shows the measured spectrum. The diagnostic stays in the PCM suite (informational).
- Not performed: listening, physical devices.
