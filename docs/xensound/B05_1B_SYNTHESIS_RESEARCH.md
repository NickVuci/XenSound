# B.05.1b — Synthesis, instrument and tuning–timbre research

Status: **Researched** (literature survey and design analysis). No listening tests have been performed. No claim below about perceived quality has been verified by XenCore.

## 0. Evidence grading

Every claim used for a design decision carries one of these labels.

- **[E] Established.** Textbook DSP, a specification, or a peer-reviewed result that has been independently replicated or is mathematically exact.
- **[M] Model.** A peer-reviewed predictive model. It is useful as an *approximate* numerical tool, but its validity is limited or contested.
- **[C] Community.** Widely used practice or a community-developed model without peer-reviewed validation.
- **[P] Proposal.** A XenCore design hypothesis to be tested. It must never be presented to users as a finding.

Bibliographic details marked † were confirmed against an online source while writing this document (see §9). Others are standard references given from the literature and should be checked before external publication.

---

## 1. Platform facts that constrain every option (Web Audio API) [E]

1. **Automation timeline.** `AudioParam` supports `setValueAtTime`, `linearRampToValueAtTime`, `exponentialRampToValueAtTime`, `setTargetAtTime`, `setValueCurveAtTime`, `cancelScheduledValues` and `cancelAndHoldAtTime`. Exponential ramps cannot cross or reach zero. XenCore's logarithmic pitch curves rely on exponential frequency ramps; the baseline measured them as exact to < 0.04 cents. Per-engine support and precision of `cancelAndHoldAtTime` must be verified before relying on it.
2. **Rates.** `OscillatorNode.frequency/detune`, `GainNode.gain`, `BiquadFilterNode.frequency/Q/gain/detune`, `DelayNode.delayTime` and `StereoPannerNode.pan` are a-rate (per sample). `AudioBufferSourceNode.playbackRate/detune` are **k-rate**, i.e. constant within a 128-frame render quantum (2.67 ms at 48 kHz). This is a measurable limitation for continuous sample glides (§2.7).
3. **Phase.** `OscillatorNode` has no phase input or phase offset, so true phase modulation and partial phase control are not available natively. `PeriodicWave` coefficients do set relative partial phases within one periodic waveform. `disableNormalization` controls amplitude normalisation.
4. **Band-limiting.** Browsers render built-in and `PeriodicWave` oscillators from band-limited tables. Chromium measured at or near the measurement floor ([audit §3.2](B05_1A_AUDIO_AUDIT.md#32-band-limiting-and-aliasing-of-built-in-waves)). The table strategy is implementation-defined, so Firefox and WebKit must be measured separately.
5. **AudioWorklet.** Custom DSP runs on the audio thread in 128-frame quanta, with `AudioParam` descriptors. The module is loaded via `audioWorklet.addModule(url)` and requires a secure context. In the single-file portable release it must be loaded from a Blob or data URL. This needs verification per engine and on the portable `file:` origin.
6. **Node costs.** Native nodes are implemented in C++ and are cheap per sample, but each costs main-thread construction and graph overhead. The baseline shows ~1.2–1.6 ms of render CPU per oscillator voice-second in this container, and 3–51 ms of main-thread scheduling for 32–1024 voices.
7. **Implementation-defined nodes.** `DynamicsCompressorNode` and `ConvolverNode` normalisation, the resampling quality of `AudioBufferSourceNode`, and `WaveShaper` oversampling filters are not specified sample-exactly. Results differ between engines. Tests on them must use tolerances, not bit-equality.

## 2. Synthesis methods

For each method: theory, implementation alternatives in this platform, correctness criteria, cost and relevance to tuning independence.

### 2.1 Oscillators and anti-aliasing

**Theory [E].** A naive (trivially sampled) sawtooth or square has an infinite spectrum. Components above Nyquist fold back as inharmonic aliases, whose positions depend on f0/fs. That makes them *pitch-dependent inharmonicity*, which is especially damaging for a system whose purpose is controlled spectra.

**Techniques [E].**

| Technique | Source | Notes |
|---|---|---|
| Band-limited impulse train (BLIT), integrated | Stilson & Smith, ICMC 1996 | Exact band-limit; integrator drift/leak management |
| Band-limited step (BLEP) correction tables | Brandt, ICMC 2001 | Good for hard sync and arbitrary discontinuities |
| PolyBLEP (polynomial BLEP) | Välimäki & Huovilainen, *IEEE Signal Processing Magazine* 24(2), 2007 † | Closed-form, cheap; residual aliasing at high f0 |
| Differentiated polynomial waveforms (DPW) | Välimäki, *IEEE SPL* 2005; Välimäki, Nam, Smith & Abel, *IEEE TASLP* 18(4), 2010 | Cheap; higher orders need care at low f0 |
| Mip-mapped wavetables | standard practice | One table per frequency band; band choice by f0. "Band" is a DSP Nyquist band, not a musical octave |
| Browser `PeriodicWave` | Web Audio spec | Band-limiting done by the browser |

**Pulse width.** The difference of two band-limited sawtooths offset in phase gives a variable-width pulse [E]. Natively this needs two oscillators with a phase relationship, which Web Audio cannot set directly, or one `PeriodicWave` per width (not modulatable). Modulatable PWM therefore needs an AudioWorklet (polyBLEP).

**Noise.** White noise from a seeded PRNG is deterministic per event ID. Pink noise can use a Voss–McCartney or filtered-white approximation. A looped `AudioBuffer` is cheap but repeats.

**Correctness criteria.** Fundamental and harmonic frequency error < 0.1 cents in PCM. Alias energy, relative to total, below an agreed threshold (proposed: ≤ −80 dB for f0 ≤ 4 kHz in Chromium, matching the built-ins). Harmonic amplitude matching the analytic series within ±0.5 dB up to 0.8·Nyquist.

**Relevance.** Oscillator spectra are harmonic by construction. Tuning independence comes from the arbitrary f0 trajectory, which the existing engine already provides exactly.

### 2.2 Subtractive synthesis and filters

**Theory [E].** A spectrally rich source is shaped by time-varying filters. Common forms are second-order sections: RBJ *Audio EQ Cookbook* biquads, the Chamberlin state-variable filter, and the topology-preserving (zero-delay-feedback) SVF (Zavalishin, *The Art of VA Filter Design*, 2012/2018). Ladder models follow Stilson & Smith (ICMC 1996) and Huovilainen (DAFx 2004, nonlinear Moog ladder).

**Alternatives.**

| Option | Modulation | Determinism | Cost | Notes |
|---|---|---|---|---|
| `BiquadFilterNode` | a-rate cutoff/Q | Spec-defined formulas | Native, cheap | Coefficients recomputed per sample when automated. Fast sweeps of direct-form biquads can produce transients; must be measured |
| `IIRFilterNode` | none | exact | cheap | Static only |
| AudioWorklet TPT-SVF | per-sample, stable under modulation | Bit-reproducible in JS (IEEE-754) | JS cost | Gives LP/HP/BP/notch from one structure |

**Tuning-independent key tracking [P].** Cutoff is expressed as a *ratio to the instantaneous nominal fundamental* (cutoff = k·f0^α, α ∈ [0,1]) or as fixed Hz. It is never expressed through note numbers. α = 1 keeps brightness constant across register; α = 0 gives a fixed formant.

**Correctness criteria.** Measured magnitude response (swept sine or noise PSD) within ±0.5 dB of the analytic response up to 0.4·fs. Resonance peak frequency error < 1 % (≈ 17 cents). No NaN or blow-up under a full-range cutoff sweep in 10 ms.

### 2.3 Envelopes

**Theory [E].** ADSR and multi-segment envelopes. Segment shapes: linear, exponential (RC-like, `setTargetAtTime`) or power-curve. Perceived loudness is closer to logarithmic in amplitude, so exponential decays sound "natural".

**Platform issue [E].** A release that starts from an arbitrary in-progress level needs `cancelAndHoldAtTime` or a separate gain stage. XenCore already uses a separate gate stage, which makes cancellation independent of the envelope. That pattern should be generalised.

**Curvature parameterisation [P].** Each segment gets a shape c ∈ [−1, 1]. Proposed mapping: c = 0 linear, c > 0 exponential-like convex, c < 0 concave. Segments are rendered as `setValueCurveAtTime` tables (≥ 64 points, deterministic) so all engines share one definition.

**Correctness criteria.** Onset within one sample of the scheduled time. Segment end times within one render quantum for k-rate stages, or one sample for a-rate. Release reaches silence (< −120 dBFS) by the declared tail time. Discontinuity ratio ≤ 1.0, as in [audit §3.4](B05_1A_AUDIO_AUDIT.md#34-discontinuity-click-proxy-80-hz-sine-gain-03).

### 2.4 Additive synthesis

**Theory [E].** A sound is the sum of partials with independent frequency, amplitude and phase trajectories (Fourier; Risset's analysed brass and bell resynthesis; Moorer, *Proc. IEEE* 1977). Sinusoidal modelling covers analysis and resynthesis (McAulay & Quatieri, *IEEE TASSP* 1986; Serra & Smith, *CMJ* 14(4), 1990, SMS). Inverse-FFT additive synthesis scales to many partials (Rodet & Depalle, ICMC 1992).

**Implementation alternatives.**

| Option | Inharmonic | Per-partial envelopes | Cost scaling | Notes |
|---|---|---|---|---|
| A. One `OscillatorNode` + `GainNode` per partial | yes | yes (native automation) | ~1 baseline voice per partial (≈ 1.2–1.6 ms per partial-second here) | Simplest; exact frequency via existing ramps; heavy graph |
| B. One `PeriodicWave` (harmonic table) | **no**, only integer multiples of f0 | no (static shape) | one oscillator | Ideal for static harmonic timbres. Rational inharmonic spectra p/q can be expressed as harmonics of f0/q, but this changes the period and the nominal fundamental (see note) |
| C. Grouped tables: harmonic groups in `PeriodicWave`, inharmonic partials as separate oscillators | partly | per group | few oscillators | Pragmatic hybrid |
| D. AudioWorklet sine bank (phase accumulators, table lookup or recursive oscillators) | yes | yes, per-partial parameter arrays | JS per partial per sample; must be measured | Full control including phase and partial-level Nyquist culling |
| E. Inverse-FFT overlap-add | yes | yes, at frame rate | ~constant per voice for large partial counts | Frame-rate envelopes; complex; later stage only |

Note on option B with rational spectra: playing f0/q with harmonics at multiples of q makes the *signal period* q times longer. That is correct for the sound, but the engine must not report the table's base frequency as the nominal pitch. Nominal pitch remains the musical f0 (decision D-009).

**Per-partial Nyquist policy [E→P].** A partial with f ≥ ~0.45·fs must be faded out smoothly, not dropped abruptly, as a glide crosses the limit. Partials below the fundamental's musical range are allowed. Only the nominal fundamental is subject to the musical 15–16 000 Hz bound.

**Correctness criteria.** Each partial's frequency within 0.1 cents. Amplitude within ±0.25 dB. Partial-specific envelope times as for §2.3. No energy above 0.5·fs, and no crossing clicks when partials are culled.

### 2.5 Frequency and phase modulation

**Theory [E] (Chowning, *J. Audio Eng. Soc.* 21(7), 1973).** With a sinusoidal modulator,

- **FM:** instantaneous frequency f(t) = fc + Δf·cos(2π fm t), so phase φ(t) = 2π fc t + (Δf/fm)·sin(2π fm t). The index is I = Δf/fm.
- **PM:** φ(t) = 2π fc t + I·sin(2π fm t).
- The output contains components at fc ± k·fm with amplitudes J_k(I) (Bessel functions). Bandwidth ≈ 2(Δf + fm) (Carson's rule).

**FM vs PM operationally [E].**
1. The two are identical for a sinusoidal modulator only if the FM depth is Δf = I·fm. Under a pitch glide with constant *Hz* depth, the FM index changes as fm moves; PM's index stays constant.
2. A DC component in the modulator shifts the FM carrier's *frequency*, i.e. a pitch error. In PM it only adds a constant phase.
3. For non-sinusoidal or feedback modulators the spectra differ.
4. Yamaha's DX-series "FM" is implemented as phase modulation.

**Platform mapping.** True FM is native: a modulator oscillator feeds a `GainNode` (depth in Hz) connected to `carrier.frequency`. Depth must follow the pitch trajectory for a constant index, which means scheduling the same logarithmic curve on the depth gain. True PM and feedback (Tomisawa-style self-modulation) require an AudioWorklet.

**Nominal pitch [P].** The event's nominal pitch trajectory always defines fc (or the operator-ratio base). The perceived pitch can differ: inharmonic c:m ratios produce ambiguous or "virtual" pitch (Terhardt [M]). The engine reports nominal pitch only. Any perceived-pitch analysis is a labelled model output.

**Aliasing.** Sidebands beyond Nyquist fold. Index limits per register (Carson bandwidth < 0.45·fs) or oversampling are needed.

**Correctness criteria.** Measured sideband amplitudes match J_k(I) within ±0.5 dB for k ≤ 5. Carrier frequency within 0.1 cents under glides (FM with tracked depth and PM). Index constant along glides for PM, and for FM with tracked depth.

### 2.6 Wavetable synthesis

**Theory [E].** Single-cycle tables are read at rate f0; "scanning" morphs between tables. Mip-mapping is used for band-limiting.

**Platform.** A `PeriodicWave` cannot be morphed continuously. Native options are a cross-fade between two oscillators, which is exact for linear spectral interpolation of two tables, or an AudioWorklet. Spectral interpolation of `PeriodicWave` coefficient sets is mathematically a linear combination of harmonic amplitudes [E], so B.05.3 spectral morphing of harmonic spectra can be realised as weighted oscillator cross-fades.

### 2.7 Sample-based synthesis

**Theory [E].** Playback-rate transposition r = f_target / f_ref changes pitch and duration together and shifts formants ("munchkinization"), so multisampling by *reference frequency zones* is standard (Massie, "Wavetable sampling synthesis", in *Applications of DSP to Audio and Acoustics*, 1998). Interpolation quality runs from linear through Hermite cubic to windowed-sinc (Smith & Gossett, ICASSP 1984). Time-stretching without pitch change, such as the phase vocoder (Laroche & Dolson, *IEEE TSAP* 1999), is a separate operation.

**Tuning-independent mapping [P].** Zones are selected by *frequency ranges in Hz* (or log-frequency) and dynamic range, with an explicit `referenceHz` per sample. No MIDI key numbers. Importers for key-based formats (SFZ `pitch_keycenter`, SF2) must convert keys to Hz under an explicitly recorded assumption (e.g. 12-EDO, A4 = 440 Hz) and store the Hz.

**Platform.** `AudioBufferSourceNode.playbackRate` is **k-rate**, so a continuous logarithmic glide becomes a staircase at 2.67 ms steps. The pitch error is bounded by the curve slope times the step: for a 1 octave/s glide (1200 cents/s × 2.67 ms) it is up to 3.2 cents when each step holds the value from the quantum start. If the scheduler could supply midpoint values it would be ±1.6 cents, but the native node evaluates automation at the quantum start, so this must be measured. An AudioWorklet sampler gives per-sample rate and a known interpolation kernel. The native node's interpolation kernel is implementation-defined [E].

**Loops.** Sustain loops need zero-crossing or cross-faded loop points, prepared offline. Release samples or release envelopes are optional.

**Assets and licensing.** See [research §7](#7-sample-library-licensing-survey-for-b055) and decision D-012.

### 2.8 Physical modelling (scope: informative only)

Karplus–Strong (Karplus & Strong, *CMJ* 7(2), 1983) and its extensions (Jaffe & Smith, *CMJ* 7(2), 1983) need a **fractional delay** (all-pass or Lagrange; Laakso et al., *IEEE SPM* 1996) to tune to arbitrary frequency. An integer delay quantises pitch to fs/N, giving errors of tens of cents at high pitch, a direct tuning-independence hazard. Digital waveguides (Smith, *CMJ* 16(4), 1992) and modal synthesis (resonator banks with independent decays) are natural for inharmonic bells and bars. Modal synthesis is equivalent to additive synthesis with exponential partial envelopes, so it is subsumed by B.05.3. Advanced physical modelling is out of initial scope; a fractionally tuned plucked string is a candidate preset engine in B.05.2/B.05.3.

### 2.9 Spectral processing (scope: analysis only initially)

The STFT, phase vocoder and SMS support analysis, resynthesis and morphing. Their initial use in XenSound is **measurement**: verifying partial positions in PCM tests and producing measured spectrum displays (B.05.8, "actual vs theoretical").

### 2.10 Mixing and effects (informative for B.05.7)

| Effect | Reference | Platform | Hazard |
|---|---|---|---|
| Reverb | Schroeder, *JAES* 1962; Moorer, *CMJ* 1979; Dattorro, *JAES* 45(9), 1997 | `ConvolverNode` with generated impulse responses (no assets) or worklet FDN | Long tails; implementation-defined normalisation |
| Delay / chorus | standard | `DelayNode` with a-rate delay | **Modulated delay changes instantaneous pitch** (Doppler): must be documented as a pitch-affecting effect |
| Compression | Giannoulis, Massberg & Reiss, *JAES* 60(6), 2012 | `DynamicsCompressorNode` (implementation-defined) or worklet | Look-ahead latency; nondeterminism across engines |
| Saturation | — | `WaveShaper` with `oversample` | Aliasing without oversampling (the current protector uses `'none'`) |
| EQ | RBJ cookbook | `BiquadFilterNode` | — |

### 2.11 Polyphonic instrument architectures surveyed

| System | Definition vs instance | Per-note expression | Tuning model | Lesson for XenSound |
|---|---|---|---|---|
| SuperCollider | `SynthDef` (compiled graph) vs `Synth` (node) with named controls; groups/node tree | arbitrary per-node controls | Hz-native | Definition/instance split; group-ordered processing |
| Csound | `instr` vs instance; p-fields per score event | p-fields, k-rate channels | Hz-native, tables | Score-event parameters separate from instrument definition |
| MIDI 1.0 / MPE (2018) | channel/program | per-note pitch bend etc. by channel rotation | key numbers plus tuning tables (Scala `.scl/.kbm`, MTS, MTS-ESP) | The key-number indirection XenCore must avoid |
| MIDI 2.0 | — | per-note controllers, per-note pitch (7.25 fixed point) | still key-anchored | Per-note identity carries expression |
| CLAP | plugin vs note (note ID) | note expressions: tuning, volume, pan, brightness, pressure… | per-note tuning offset | Note ID ↔ XenCore event ID; expression streams keyed by note |
| Web libraries (e.g. Tone.js) | instrument objects | — | Hz | Polyphony via voice pools with stealing (XenCore instead rejects) |

Common pattern [E/C]: (1) an immutable *definition* (graph or patch); (2) a *preset* (parameter values); (3) a *sounding voice* (instance) receiving per-note controls; (4) *buses/groups* for mixing. XenCore adds a requirement those systems lack: **the musical event identity is primary, and the pitch is a continuous physical trajectory, not a key.**

### 2.12 Determinism

PRNG-based sources (noise, random modulation) must be seeded from stable identifiers (instrument instance ID + event ID + parameter path) so that the same project renders the same signal in the same engine [P]. Cross-engine bit-equality is not achievable for implementation-defined nodes [E]. Tests must use per-engine tolerances.

---

## 3. Tuning, spectrum and consonance

### 3.1 Findings

| # | Claim | Grade | Source |
|---|---|---|---|
| T1 | Beating and roughness between nearby partials contribute to sensory dissonance. For two pure tones, dissonance peaks near a quarter of a critical bandwidth | E (replicated) | Helmholtz 1863; Plomp & Levelt, *JASA* 38, 1965; Kameoka & Kuriyagawa, *JASA* 45, 1969 |
| T2 | Summing pairwise partial roughness gives a *dissonance curve* whose local minima, for harmonic spectra, fall at simple ratios (unison, 2:1, 3:2, 5:3, 4:3, 5:4, 6:5…) | M | Plomp & Levelt 1965; Sethares, *JASA* 94(3):1218–1228, 1993 † |
| T3 | For a given spectrum, the minima occur where partials coincide. Stretched, compressed or otherwise inharmonic spectra move the minima, so a spectrum can be designed whose minima fall on the steps of a given non-just scale (e.g. 10-EDO, 11-EDO, Bohlen–Pierce) | M (mathematical property of the model) | Pierce, *JASA* 40, 1966 (8-tone spectra); Sethares 1993 †; Sethares, *Tuning, Timbre, Spectrum, Scale*, Springer 1998, 2nd ed. 2005 † |
| T4 | Listeners' consonance judgements change with timbre, including preferences for inharmonic intervals matched to stretched or compressed spectra and to the bonang/slendro case | E (large-scale behavioural; 235 440 judgements, US and South Korea) | Marjieh, Harrison, Lee, Deligiannaki & Jacoby, *Nature Communications* 15:1482, 2024 † |
| T5 | Consonance is composite: interference (roughness), periodicity/harmonicity, and cultural familiarity. Roughness alone is insufficient. Marjieh et al. additionally model a *liking* of slow beats | E (meta-analysis plus corpus modelling) / M (specific models) | Harrison & Pearce, *Psychological Review* 127(2):216–244, 2020 †; Marjieh et al. 2024 † |
| T6 | Individual consonance preferences correlate with preference for harmonicity more than with aversion to beating | E (single study, widely cited) | McDermott, Lehr & Oxenham, *Current Biology* 20(11), 2010 |
| T7 | Chords of stretched-partial tones in matching stretched tunings keep reduced roughness, but conventional harmonic "function" (e.g. cadential finality) is weakened | E (early, small-sample) | Mathews & Pierce, *JASA* 68, 1980; Slaymaker, *JASA* 47, 1970; Geary, *JASA* 67, 1980 |
| T8 | Harmonic entropy measures interval ambiguity against a harmonic template | C | Erlich (community; not peer-reviewed in this form) |
| T9 | Spectral pitch-class similarity models relate spectra and tunings | M | Milne, Sethares et al. (e.g. *J. Math. & Music* 2011); Sethares et al., "Spectral tools for dynamic tonality and audio morphing", *CMJ* 33(2), 2009 |

Synthesis: it is **established** that spectra and tuning interact perceptually, and that roughness-based dissonance curves predict *where* sensory roughness minima lie for a spectrum. It is **not established** that minimising a roughness model produces musical consonance, tonal function or preference in context. Harmonicity and familiarity also matter (T5–T7). XenSound will therefore present dissonance-curve outputs as "*Plomp–Levelt/Sethares roughness model prediction*", never as "consonance". Where available, it will offer a harmonicity-related model alongside.

### 3.2 The model (for numerical tools)

Sethares' parameterisation of the Plomp–Levelt curve for partials (f1, a1), (f2, a2), f1 ≤ f2:

d = w(a1, a2) · [exp(−b1·s·(f2 − f1)) − exp(−b2·s·(f2 − f1))], s = d* / (s1·f1 + s2)

with b1 = 3.5, b2 = 5.75, d* = 0.24, s1 = 0.0207, s2 = 18.96. The total dissonance of two complex tones is the sum over all partial pairs, within and across tones. The amplitude weighting w differs between publications: the product a1·a2 in the 1993 paper, min(a1, a2) in later editions. Other loudness-based variants exist (e.g. Vassilakis). **XenSound must name the variant used in every output** (decision D-014). This is deterministic arithmetic and can be unit-tested exactly in Node.

### 3.3 Methods for tuning-associated spectra

All are **[P] proposals** to be evaluated in B.05.3. Each yields *partial ratios relative to the nominal fundamental*, which is consistent with D-009.

| Method | Construction | Suits | Exactness |
|---|---|---|---|
| S1 Harmonic | rₙ = n | JI and harmonic-series music | exact |
| S2 Subset harmonic | rₙ ∈ selected n (e.g. odd only) | Tritave/Bohlen–Pierce (odd harmonics emphasise 3:1) | exact |
| S3 Stretch / compress | rₙ = n^β, β = log₂(P) for pseudo-octave P (P = 3 gives a tritave) | Octave-stretched EDOs, non-octave EDs | numerical (β irrational) |
| S4 Spectral mapping to a tuning | Map each harmonic n to the tuning's nearest interval to n in log space (Sethares 1993 method for N-EDO; Pierce 1966) | EDOs, EDk, arbitrary interval sets | exact if the tuning is exact (ED steps as `k^(i/N)`) |
| S5 Tempered harmonic series | For a regular temperament with mapping M and tuned generators g: rₙ = ∏ g_j^{(M·monzo(n))_j} — partials coincide exactly at tempered consonances | Regular temperaments and their MOS scales | exact symbolic (xen-math monzos/vals) |
| S6 Optimised spectrum | Numerical optimisation of partial positions or amplitudes to place dissonance-curve minima on a target interval set | Unequal, aperiodic collections | numerical; local optima; seed-deterministic |
| S7 Measured / inharmonic physical | Free bar (≈ 1 : 2.756 : 5.404 : 8.933), stiff string rₙ = n·√(1 + Bn²) (Fletcher 1964), bells | Percussion; reference inharmonicity | E (published physics) |

S4–S6 tie into XenCore's exact tonal machinery, because the spectrum can be *derived* from a tonal reference. That raises the architecture question addressed by decision D-010: such a spectrum is an **explicit, recorded derivation** (instrument parameter `spectrum = derived(from: referenceId, method, parameters)`), frozen at derivation time unless the user opts into a live link. This preserves principle 3.2: changing a tuning does not implicitly change a timbre.

### 3.4 Verification levels for spectral work

1. **Theoretical:** partial ratios computed exactly (symbolic) or numerically.
2. **Numerical:** the dissonance curve from §3.2 computed in Node, with minima located and compared to target intervals (cents error, depth of minimum, width).
3. **Acoustic:** native PCM rendering, measured partial frequencies and amplitudes, and the dissonance curve recomputed from *measured* partials.
4. **Perceptual:** a listening protocol (B.05.9). Results are reported separately and never merged into (1)–(3).

## 4. Requirements derived from the research

R1. Nominal pitch is a continuous logarithmic trajectory in Hz, defined by the musical event, and is the sole reference for all frequency-relative parameters.
R2. Partial and operator frequencies are ratios (real numbers, optionally exact symbolic provenance) to the nominal pitch, or fixed Hz.
R3. Musical frequency bounds apply to nominal pitch only. Acoustic components above ~0.45·fs are culled smoothly per component.
R4. Instrument definitions are immutable and versioned. Presets are parameter sets. Voices are instances bound to event IDs.
R5. Every time-varying control declares its time base (event-relative, absolute, rhythmic or audio-clock) and its interpolation law.
R6. Cancellation, revision and capacity semantics of the existing engine apply unchanged to every engine.
R7. Output headroom management precedes the protector. Instrument loudness is normalised so that switching instruments does not change the musical dynamic scale unpredictably.
R8. Determinism: identical inputs give identical scheduling. Randomness is seeded from stable IDs.
R9. Every engine has a PCM oracle and a cost model expressed in the shared budget unit.
R10. Spectral derivations from tunings are explicit, recorded and frozen by default.

## 5. Constraints

C1. No production dependencies by default (current policy).
C2. Portable single-file release must keep working, including the `file:` origin.
C3. Existing projects (v1–v5) must load and render identically with the legacy instrument.
C4. No persistence change before approval.
C5. Workstation and B.04 code paths remain untouched until an integration stage is approved.
C6. Physical-device and listening claims require actual tests.

## 6. Implementation alternatives (summary; full comparison in [proposal §9](B05_1CDE_ARCHITECTURE_PROPOSAL.md#9-implementation-alternatives))

| Alternative | Summary | Main risk |
|---|---|---|
| N: Native-node engines only | Instruments compile to graphs of native nodes per voice | No PM/feedback/PWM/phase; graph cost grows with partials |
| W: AudioWorklet engine | One worklet processes all voices of an instrument | Worklet loading in the portable release; JS DSP cost; re-implements well-tested native features |
| **H: Hybrid (recommended)** | Native graphs for oscillator/subtractive/FM/sample/legacy; worklet engines only where native nodes cannot express the method (PM, feedback, PWM, large additive banks), behind the same interface | Two code paths to verify; mitigated by a shared PCM oracle |
| X: WebAssembly DSP | Compiled DSP in a worklet | Build toolchain and dependency; deferred |

## 7. Sample library licensing survey (for B.05.5)

Not a licensing determination. Every asset must be re-verified against its primary licence text at import time and recorded in an asset manifest.

| Library | Licence as reported | Status |
|---|---|---|
| Versilian Community Sample Library (VCSL) | CC0 (reported by Versilian Studios; includes much of VSCO 2 CE) † | Candidate; verify per file |
| VCSL Keys | CC0 (reported) † | Candidate |
| VSCO 2 Community Edition | not confirmed in this survey | Verify before use |
| Salamander Grand Piano (Alexander Holm) | CC BY 3.0 (reported) † | Usable with attribution; large; optional library only |
| University of Iowa MIS | informal "use without restriction" statement; no formal licence found † | Do not distribute until terms are confirmed in writing |

Size strategy (D-012): no samples in the core bundle. Optional libraries are separate downloadable packs referenced by content hash, and missing packs degrade to an explicit fallback instrument with a visible notice.

## 8. Open research questions (to be answered by experiments, not assumption)

Q1. Real-time voice capacity for each engine in Chromium, Firefox and WebKit on reference hardware.
Q2. Biquad modulation artifacts under fast sweeps, compared with a worklet TPT-SVF.
Q3. AudioWorklet loading and timing precision from the portable `file:` release in all engines.
Q4. Firefox and WebKit `PeriodicWave` band-limiting quality.
Q5. Cost of a k-rate staircase vs a worklet sampler for sample glides (measured cents error).
Q6. Whether spectra from S4/S5 produce dissonance-curve minima within ±5 cents of target intervals for common EDOs and temperaments (numerical), and how listeners rate them (perceptual, B.05.9).

## 9. Sources confirmed online during this research (†)

- Sethares 1993, JASA 94(3):1218–28: https://sethares.engr.wisc.edu/papers/consance.html ; https://minds.wisc.edu/items/7863133e-0664-4bd5-b039-f2eb2bd12d92 ; book: https://sethares.engr.wisc.edu/paperspdf/ttss.pdf ; https://en.wikipedia.org/wiki/William_Sethares
- Marjieh et al. 2024, Nat. Commun. 15:1482, doi 10.1038/s41467-024-45812-z: https://www.nature.com/articles/s41467-024-45812-z.pdf ; https://pmc.ncbi.nlm.nih.gov/articles/PMC11258268
- Harrison & Pearce 2020, Psychol. Rev. 127(2):216–244: https://pmc.ncbi.nlm.nih.gov/articles/PMC7032667 ; https://cms.mus.cam.ac.uk/publications/harrison-pearce-simultaneous-consonance/
- Välimäki & Huovilainen 2007, IEEE SPM 24(2):116–125, doi 10.1109/MSP.2007.323276: https://manuscript.isc.ac/Inventory/49/1195065.htm ; DPW: https://mac.kaist.ac.kr/pubs/jnam-taslp2010.pdf
- VCSL / Versilian: https://versilian-studios.com/vcsl/ ; https://github.com/sgossner/VCSL ; https://versilian-studios.com/vsco-community/ ; Salamander: https://sfzinstruments.github.io/pianos/salamander
- Iowa MIS: https://theremin.music.uiowa.edu/MIS.html ; secondary: https://metafilter.com/102076/Free-HighQuality-Musical-Instrument-Samples
