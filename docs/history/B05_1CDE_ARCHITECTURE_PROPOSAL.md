# B.05.1c–e — XenSound architecture proposal

Status: **PROPOSED — awaiting approval.** Nothing in this document is implemented. No persistence schema, workstation or B.04 change is made by this proposal. Decisions referenced as D-nnn are tracked in [DECISIONS.md](DECISIONS.md); the questions requiring an explicit answer are collected in [§14](#14-decisions-requested).

Inputs: [B.05.1a audit](B05_1A_AUDIO_AUDIT.md), [B.05.1b research](B05_1B_SYNTHESIS_RESEARCH.md).

---

## 1. Goals and non-goals

Goals: a tuning-independent, reusable instrument and synthesis layer inside `xen-audio`. It plays XenCore's existing musical events through selectable instruments, keeps the accepted sine behaviour as a bit-identical legacy instrument, and grows by stages (B.05.2–B.05.9) without architectural replacement.

Non-goals for B.05.1–B.05.2: plugin hosting, modular patching UI, MIDI I/O, mastering, large bundled sample sets, workstation UI, persistence changes.

## 2. Concepts and identity (B.05.1c)

```
             ┌────────────── definition layer (immutable, versioned, code + schema) ──────────────┐
Engine  ──►  InstrumentDefinition {definitionId, version, engine, parameterSpecs, defaults, modulation slots, resources}
             └──────────────────────────────────────────────────────────────────────────────────────┘
                      ▲ referenced by
Preset      {presetId, name, category, tags, definition:{id,version}, values (partial), provenance}     (immutable, shareable)
                      ▲ instantiated as
Instrument  {instanceId, name, definition:{id,version}, values (fully resolved snapshot), presetOrigin?, busId}
instance    (belongs to a project/session; stable ID; edited copy-on-write)
                      ▲ assigned to
Musical event {id, time, pitchCurve, amplitude}  ──(assignment: eventId → instanceId)──  per-event expression
             (unchanged xen-music identity)          {overrides: {path: value}, automation: {path: lane}}
                      │ realised at play time
Voice       runtime only: {voiceId = eventId[:layer], instanceId, groupId, revision, nodes, cost}
```

| Concept | Owner | Mutability | Identity rule |
|---|---|---|---|
| **Engine** | code (`xen-audio/engines/*`) | code release | `engineId@engineVersion`, e.g. `legacy-oscillator@1` |
| **Instrument definition** | built-in library (later: user) | immutable per version | `definitionId` (namespaced, e.g. `xs.subtractive`) + integer `version`. A breaking parameter change gives a new version with a pure migration function |
| **Preset** | preset library | immutable; "edit" = new preset | `presetId` (namespaced, stable); carries `definition {id, version}` |
| **Instrument instance** | project/session | editable; every edit is a new value in history | `instanceId` (project-unique, like event IDs). Stores the **fully resolved parameter snapshot**, so a project never changes when a library preset changes (D-006) |
| **Event assignment** | project/session | editable | `eventId → instanceId`; absent means project default, and the default default is `legacy-sine` |
| **Event expression** | project/session | editable | keyed by `eventId` + parameter path |
| **Voice** | `xen-audio` runtime | ephemeral | `voiceId` = event ID (plus layer suffix for layered instruments), `groupId`, `revision` as now |

Sharing with independent expression: many events reference one instance. Each event's voice is created from the instance's snapshot *plus* that event's own overrides and automation. Changing an instance changes every event assigned to it; changing an event's expression changes only that voice. Changing the assignment never touches the event's pitch, time or identity (principle 3.2).

### 2.1 Parameter specification

```js
/** @typedef {{
 *  path: string,                 // 'filter.cutoff', 'osc[1].ratio', 'partials[3].gain'
 *  label: string,
 *  unit: 'hz'|'ratio'|'cents'|'seconds'|'db'|'gain'|'percent'|'normalized'|'enum'|'boolean'|'integer',
 *  range: [number, number],      // validity range; authoring rejects values outside (no silent clamp)
 *  default: number|string|boolean,
 *  scale: 'linear'|'log'|'db',   // for UI mapping and for interpolation (below)
 *  frequencyReference?: 'nominal'|'absolute',   // for hz/ratio parameters
 *  rate: 'init'|'k'|'a',         // init = fixed at voice creation; k = per render quantum; a = per sample
 *  modulatable: boolean,
 *  interpolation: 'linear'|'log'|'db'|'step',
 *  enumValues?: string[],
 *  costHint?: 'partialCount'|'operatorCount'   // parameters that change voice cost
 * }} ParameterSpec */
```

Validation lives in pure, DOM-free and Web-Audio-free modules, so Node tests and non-audio consumers (lesson tools, analysers) can use it (D-002).

### 2.2 Instrument resources

A definition declares resources: `{worklets: [moduleId], periodicWaves: [tableId], buffers: [assetRef], tailSeconds(params), costModel(params, sampleRate)}`. Resources load in `prepareInstruments()` (async, cached per context) before scheduling, never inside the transport pump.

## 3. Time bases and interpolation semantics (B.05.1d)

| Time base | Meaning | Where it exists | Converted by |
|---|---|---|---|
| **Rhythmic** | exact beats on a tempo map / Xen Rhythm reference | xen-rhythm, xen-music (anchored projects) | xen-music realisation (existing) |
| **Absolute** | project seconds | xen-music realised projects | transport anchor (existing) |
| **Event-relative** | seconds since event onset, *or* normalised position 0–1 of event duration | event expression, envelopes, pitch curve | voice scheduling |
| **Audio-clock** | `AudioContext.currentTime` seconds | xen-audio only | transport (existing) |

Rules:
1. `xen-audio` receives only **audio-clock onset/release** plus **event-relative offsets**, exactly as `scheduleFrequencyVoices` does today. It never sees beats or tempo.
2. Automation authored rhythmically (e.g. "swell to the next beat") is stored with rhythmic knot anchors and realised to event-relative seconds by xen-music, the same way pitch knots are realised today. Tempo changes therefore move rhythmic knots and leave seconds knots fixed. This mirrors the accepted native-time rule (B.03.6 decision E).
3. Envelope stages (ADSR) are **event-relative seconds** and do not scale with tempo. Optional "tempo-synced" LFO rates are realised by xen-music into Hz (with tempo ramps → frequency trajectory) before reaching audio.

Interpolation laws, declared per parameter:

| Law | Segment between knots (t0, v0) → (t1, v1) | Used for | Native mapping |
|---|---|---|---|
| `log` | v = v0 · (v1/v0)^u | frequency, ratios, cutoff, rates | `exponentialRampToValueAtTime` (exact, as for pitch) |
| `db` | gain = 10^((dB0 + u·(dB1 − dB0))/20), with an explicit −∞ handled as a final linear segment to 0 | amplitude in dB | exponential ramp (exact) |
| `linear` | v = v0 + u (v1 − v0) | pan, mix, morph position, pulse width, linear gain | `linearRampToValueAtTime` (exact) |
| `step` | v0 until t1 | enums, switches | `setValueAtTime` |

(u = (t − t0)/(t1 − t0).) The final value holds until release; after release only the engine's release stage acts. These definitions are the PCM test oracles.

Combination order for a parameter at time t, in the parameter's natural domain (log domain for `log`, dB for `db`, value otherwise):

```
value = instance snapshot
      ⊕ event override          (replace)
      ⊕ automation lane         (mode 'absolute' = replace; mode 'relative' = add in natural domain)
      ⊕ modulators (env, LFO…)  (add in natural domain, scaled by depth)
render value = limit to spec.range (documented render-time safety limit; authoring rejects out-of-range data, so only modulation sums can hit it, and the editor reports when they do)
```

Pitch is special: the **nominal pitch trajectory** is the event's `pitchCurve` and is never modified by instruments. Synthesis-level vibrato is a modulator on an *acoustic* `pitchOffset` parameter (cents, a-rate), applied after the nominal trajectory. It is stored as instrument or expression data, never in `pitchCurve` (B.05.6 requirement). Measurements and displays label which one they show.

## 4. Voice lifecycle

```
request ─► validate (whole batch: params, curves, capacity+cost) ─► reject batch atomically on any failure
   │
   ▼
scheduled: nodes built, sources started at onset; nothing audible before onset (gain 0)
   │ onset
   ▼
sounding: nominal pitch curve + automation + modulators scheduled on AudioParams
   │ event release (audio clock)
   ▼
releasing: engine release stage (instrument-defined tail, e.g. 0.06–8 s)
   │ tail end + margin
   ▼
ended: nodes disconnected, capacity freed (onended)

cancel at any time (Stop, cancelGroup, cancelRevision, context interruption):
   not yet started → never starts (gate set to 0, sources stopped)       [existing semantics]
   sounding/releasing → gate fades over 60 ms raised cosine, then stop  [existing semantics]
```

Cancellation is not musical release: Stop always uses the shared 60 ms gate fade, even for instruments with long release tails (decision D-011). The transport's end-of-playback becomes `max(release + tailSeconds)`, so tails are heard at the end of a piece. Pause and Stop still cut through the gate.

**Voice shell (shared, owned by xen-audio core).** It owns the gate node, group and revision membership, capacity and cost accounting, the `onended` cleanup, and the cancellation token. An engine only builds the *source subgraph* that feeds the gate. This makes requirement R6 (identical cancellation semantics for every engine) structural rather than per-engine.

## 5. Signal flow

```
per voice:   [engine source subgraph] ─► envelope gain ─► GATE (shell) ─┐
                                                                         ▼
per instrument instance (B.05.7):                 instrument bus: gain ─► pan ─► [insert FX] ─┐
                                                                                              ▼
mix (B.05.7):                                     channel/bus gain, mute/solo ─► [send FX] ─► mix bus
                                                                                              ▼
output (existing, preserved):     headroom gain (new, B.05.2) ─► protector (existing WaveShaper) ─► master volume ─► destination
```

Until B.05.7, an instrument bus is a single gain node feeding the existing `output`. The **legacy path** (`scheduleFrequencyVoices`, `startVoiceHz`, legacy cents APIs) keeps connecting voices directly to the existing `output` with unchanged node graphs. The headroom stage defaults to unity, so the legacy output is unchanged (§8).

## 6. Public API (B.05.1e)

### 6.1 Pure modules (Node, browser, no Web Audio)

```js
// packages/xen-audio/sound/index.mjs  (proposed export subpath 'xen-audio/sound')
export const BUILTIN_DEFINITIONS;            // frozen InstrumentDefinition[]
export const BUILTIN_PRESETS;                // frozen Preset[]
export function getDefinition(id, version);
export function validateParameters(definition, values) -> ResolvedParameters   // throws on invalid
export function instantiate(preset | {definition, values}, {instanceId, name}) -> InstrumentInstance
export function migrateInstance(instance) -> InstrumentInstance                 // definition version upgrades
export function validateExpression(definition, expression) -> Expression
export function sampleLane(lane, spec, offsetSeconds) -> number                 // the interpolation oracle

// packages/xen-audio/sound/spectra.mjs
export function harmonicSpectrum(n, {rolloff}), stretchedSpectrum(n, beta), mappedSpectrum(tuning, n), ...
export function dissonanceCurve(spectrumA, spectrumB?, {model: 'sethares1993-product'|'sethares-min', range, steps})
export function localMinima(curve) -> [{ratio, cents, depth, width}]
```

### 6.2 Engine additions (additive; every existing method and signature unchanged)

```js
const audio = createXenAudioEngine({...existing options, budget: 512 /* in OVE, see §6.6 */});

await audio.prepareInstruments(instances);          // load worklets/tables/buffers; idempotent; cached per context
audio.scheduleInstrumentVoices([{
  voiceId, onsetAudioSeconds, releaseAudioSeconds,
  frequencyHz | pitchCurve,                         // nominal pitch, identical contract to scheduleFrequencyVoices
  instrument: instance,                             // resolved InstrumentInstance
  dynamic: 0..1,                                    // musical dynamic (event.amplitude)
  expression?: {overrides, automation},             // event-relative seconds
  seed?: string                                     // deterministic randomness
}], {groupId, revision}) -> tokens                  // same token/cancel/revision semantics
const held = audio.startInstrumentVoice(hz, instance, {groupId, dynamic})  // live/preview: retuneHz, release, cancel
audio.getStatus() -> {...existing, budgetUsed, budget}
audio.getInstrumentInfo(instance) -> {tailSeconds, costPerVoice, resourcesReady}
```

`scheduleFrequencyVoices(events)` remains, and is defined as `scheduleInstrumentVoices` with the `legacy-oscillator` instrument `{wave, gain}`. During B.05.2 the old code path stays in place; equivalence is proven by PCM equality tests before any internal consolidation (D-004).

### 6.3 xen-music adapter (additive)

```js
toAudioEvents(project, {audioStartSeconds, fromSeconds, resolveSound?})
// resolveSound(event) -> {instrument, expression} ; absent → current output, byte-identical
```

Until persistence is approved, sound assignment is session-only data held by the caller (workstation or lab page), passed through `resolveSound`.

### 6.4 Transport (additive)

`createXenTransport({..., resolveSound})`. `play()` awaits `audio.prepareInstruments(...)` after `prepare()` and before anchoring. End time includes tails. Pump, look-ahead, underrun and capacity semantics are unchanged.

### 6.5 Engine interface (internal)

```js
/** @typedef {{
 *  engineId: string, engineVersion: number,
 *  resources(params): ResourceList,
 *  costPerVoice(params, sampleRate): number,        // OVE
 *  tailSeconds(params): number,
 *  buildVoice(ctx: {context, input: AudioNode /* gate input */, onset, release,
 *      nominal: {hz, points}, dynamic, params, lanes, seed}): {sources: AudioScheduledSourceNode[], nodes: AudioNode[]}
 * }} SynthesisEngine */
```

The shell schedules `stop()` on all sources at the end of the tail and handles cancellation. Engines must not schedule anything after `release + tailSeconds`.

### 6.6 Capacity and cost

Unit: **OVE (oscillator-voice equivalent)** = measured render cost of one legacy oscillator voice (baseline ≈ 1.2–1.6 ms of CPU per voice-second in the reference container). Each engine's `costPerVoice` comes from its benchmark, e.g. a 32-partial native additive voice ≈ 32+ OVE. Rules:
- The existing `maxVoices` limit stays and still counts voices.
- An additional `budget` (default 512 OVE, the same order as today's capacity) limits summed cost.
- Batches exceeding either limit are rejected atomically (existing reject-not-steal rule). The transport pauses with `capacity`, as now.
- Never silently reduce quality. Reduced-cost variants (fewer partials) exist only as explicit user choices, shown as such.

## 7. Dynamics, loudness and headroom

- `dynamic` (musical, = `event.amplitude` ∈ [0,1]) is distinct from instrument output level and from mixer gain.
- Legacy instrument: output gain = dynamic, linear (unchanged).
- New instruments: gain = `dynamicCurve(dynamic) × normalisation`. The default `dynamicCurve` is linear with optional per-instrument mapping, e.g. to brightness (velocity-to-filter). `normalisation` is computed per preset from a reference render so that RMS at dynamic 0.14 and nominal 220 Hz matches the sine reference RMS (0.099) (D-008). This is a measured, recorded number, not a perceptual claim. A K-weighted loudness alternative (ITU-R BS.1770 style) is to be evaluated in B.05.7.
- Headroom stage before the protector: default 1.0 (legacy-identical). New instruments are normalised to the sine reference so that typical polyphony stays below the 0.6 knee. Audit §3.5 shows 5 coherent sine voices at 0.14 already reach it.

## 8. Compatibility strategy

1. Existing public API, exports and constants are untouched. All existing tests run unmodified, and are not weakened.
2. A `legacy-oscillator@1` engine replicates the current voice graph exactly: oscillator → envelope gain (4 ms linear attack to gain, flat sustain) → gate (60 ms raised-cosine release, stop at +70 ms). Acceptance test: Chromium PCM of the same events through `scheduleFrequencyVoices` and through `scheduleInstrumentVoices` + `legacy-sine` must be **sample-identical**. Firefox and WebKit are tested against each engine's own legacy render.
3. Projects without sound data play with `legacy-sine`, gain = amplitude: byte-identical audio events and PCM.
4. Instrument changes never modify musical data. The existing oracle (4000 operations) must remain byte-identical when sound assignments are changed (B.05.8 test).
5. B.04 isolation: XenSound modules are new files. Edits to existing files are additive, limited to `xen-audio/index.mjs` (new methods) and later `xen-music/audio-events.mjs` and `xen-transport/index.mjs` (optional `resolveSound`). B.04 fixes can be merged into this branch. XenSound does not flow back.

## 9. Implementation alternatives

### 9.1 DSP architecture

| | N: native nodes only | W: AudioWorklet only | **H: hybrid (recommended)** | X: WASM worklet |
|---|---|---|---|---|
| Sine/oscillator/subtractive/FM | yes, cheap, a-rate automation exact | yes (re-implemented) | native | — |
| PM, feedback FM, PWM, phase control | **no** | yes | worklet engines | yes |
| Large additive banks (> ~32 partials) | heavy graph | efficient (one processor) | worklet bank; native for small | most efficient |
| Pitch accuracy oracle | existing exponential ramps | must re-implement log ramps per sample | native path reuses existing; worklet path tested against same oracle | same as W |
| Portable `file:` release | no risk | **risk (Q3)** | risk confined to worklet engines; native instruments always work | risk + toolchain |
| Main-thread cost | node construction per voice | low | mixed | low |
| Dependencies | none | none | none | toolchain |
| Determinism | spec-level | IEEE-754 JS | both | high |

Recommendation H: start with native engines (B.05.2 needs nothing else). Introduce a single shared worklet runtime in B.05.3/B.05.4, gated by Q3 evidence.

### 9.2 Voice model

| Option | Pros | Cons |
|---|---|---|
| **One native subgraph per event voice (recommended for native engines)** | Matches current engine; exact AudioParam automation; per-voice cancellation free | Node count grows with polyphony × complexity |
| One worklet per instrument instance rendering all its voices | Efficient for dense polyphony; one place for voice math | Cancellation and revision must be mirrored by messages with audio-clock timestamps; more test surface |

### 9.3 Package placement

| Option | Notes |
|---|---|
| **Subpaths of `xen-audio` (`xen-audio/sound`, `xen-audio/engines/*`) (recommended)** | Matches the brief ("extension of xen-audio"); one package; the pure modules stay importable without Web Audio |
| New `packages/xen-sound` | Cleaner separation; one more package to version and wire into the portable build |

### 9.4 Persistence (proposal only; implementation after approval, see [§10](#10-persistence-proposal-not-for-implementation-yet))

### 9.5 Loudness normalisation

RMS-matched to the sine reference (recommended initially: simple, measurable, deterministic), vs K-weighted loudness (closer to perception; more code), vs none (user balances manually; switching instruments changes balance).

## 10. Persistence proposal (not for implementation yet)

| Option | Shape | Pros | Cons |
|---|---|---|---|
| **P1: `sound` section in a new workstation envelope (v6), keyed by event ID (recommended)** | `{format:'xen-workstation-v6', music, reference, pitchContext…, sound:{format:'xen-sound-v1', defaultInstance, instances:[…], assignments:{eventId: instanceId}, expression:{eventId:{overrides, automation}}, buses:[…], assets:[…]}}` | xen-music events, hashes, equality and identity oracles unchanged; sound validated independently; legacy export can drop `sound` with an explicit loss report (existing pattern) | Event duplicate/split/delete must transform `sound` entries in the same history transaction |
| P2: per-event fields (`xen-music-v4`: `event.sound`) | data travels with the event | Simple for copy and split | Changes the musical event schema, equality and identity; touches every accepted music validator and test |
| P3: separate sidecar file | No change to project files | Two-file projects; easy to lose sync; poor portability |

Common rules (any option):
- **Instances embed resolved parameter snapshots** plus preset provenance `{presetId, definition:{id, version}}`. A project is self-contained (D-006).
- **Missing engine, definition version or asset:** load anyway, keep the unknown data verbatim for round-trip, play with the explicit fallback `legacy-sine`, and show a visible notice listing affected events. Never drop data silently.
- **Versioning:** definition upgrades are pure, tested migration functions. The decoder rejects unknown fields in known formats (existing strict-JSON policy). Upgrades are explicit, as with v5.
- **Assets:** referenced by content hash (`sha256`) + optional URI + licence record. Portable projects may embed small assets (size-capped) or reference optional library packs.
- **Automation transformation rules** (B.05.6): event-relative-seconds automation moves with the event. On time scaling it scales by the same factor; tempo changes affect only rhythmic-anchored knots. Split divides lanes at the split offset, inserting interpolated knots. Duplicate copies with the new ID. Pitch transformations never alter timbral automation unless a parameter is `frequencyReference:'absolute'`, in which case it is left unchanged and documented.

## 11. Testing and verification strategy

| Level | What | Where |
|---|---|---|
| Unit (Node) | parameter validation, interpolation oracle (`sampleLane`), spectra and dissonance math (exact or tolerance), migrations, cost models | `packages/xen-audio/tests/*.test.mjs` |
| Mocked graph | scheduling, cancellation, revisions, capacity/cost preflight, rollback per engine | existing fake-context pattern |
| Native PCM (Chromium in CI; Firefox/WebKit via workstation workflow) | per-engine frequency (≤ 0.1 c), partial ratios, sidebands vs Bessel, envelope timing, filter response, aliasing, legacy sample-identity | `tests/render*.mjs`, OfflineAudioContext adapter extended additively |
| Benchmarks | OVE cost per engine, scheduling ms, budget validation vs [baseline](baseline-chromium.json) | `bench/*.mjs`, CI artifact (non-gating at first; regression thresholds after two stable CI runs) |
| Regression | all existing suites unchanged (core 359, music 72, audio 15+, transport, rhythm, workstation unit + browser) | existing workflows |
| Musical | the project set of brief §B.05.9 | B.05.9 |
| Listening | documented protocol; results recorded separately | human; never claimed without execution |

## 12. Browser and portable deployment

- Native engines: no deployment change.
- Worklet engines: module source is inlined and loaded via a Blob URL, so the portable single file works. This must be verified on `http(s):` and `file:` in Chromium, Firefox and WebKit, and on physical Safari. If unavailable, those instruments report `unavailable` with an explicit notice and fall back to `legacy-sine` for the affected events. Native instruments are unaffected.
- Sample packs: optional; fetched or imported by the user; never required for core function.
- Context interruption (iOS and others): existing invalidation applies to all engines unchanged.

## 13. Proposed B.05.2 increment (first implementation, after approval)

1. Voice-shell extraction internal to `xen-audio`, legacy path untouched; `legacy-oscillator@1` engine; PCM sample-identity test.
2. Pure `sound` modules: parameter specs, validation, instances, interpolation oracle.
3. `subtractive@1` native engine: up to 3 oscillators (built-in waves + `PeriodicWave` custom), ratio/detune in cents relative to nominal, mix; noise via a seeded buffer; ADSR with curvature on amplitude; `BiquadFilterNode` LP/HP/BP/notch with resonance, filter envelope and nominal-pitch key tracking.
4. Headroom stage (default unity) and RMS normalisation per preset.
5. Ten foundational presets (brief list), plus `reference-sine` (= `legacy-sine`, neutral reference).
6. Cost measurements in OVE; budget preflight.
7. A standalone "XenSound lab" page (not the workstation) to audition presets on arbitrary Hz and glides. This keeps B.05.2 out of workstation code.
8. Pulse-width modulation and PM wait for the worklet runtime (B.05.3/4); static pulse widths are possible via `PeriodicWave`.

Exit criteria are listed in [XENSOUND_PLAN.md](XENSOUND_PLAN.md#b052--fundamental-synthesis-and-expressive-control-current-acceptance-record).

## 14. Decisions requested

1. **D-002** Package placement: subpaths of `xen-audio` (recommended) or a new `xen-sound` package?
2. **D-005** DSP architecture: hybrid native + worklet (recommended)?
3. **D-006** Instances store full resolved parameter snapshots with preset provenance (recommended)?
4. **D-007** Persistence *direction*: P1 sidecar `sound` section keyed by event ID in a future v6 (recommended). Schema details would come back for separate approval before implementation.
5. **D-008** Loudness: RMS-normalise new presets to the sine reference (recommended)?
6. **D-010** Tuning-derived spectra are frozen at derivation, with an optional explicit live link (recommended)?
7. **D-011** Stop/cancel always uses the 60 ms gate fade regardless of instrument release (recommended)?
8. **D-013** Budget unit OVE with default 512 and atomic rejection (recommended)?
9. **B.05.2 scope** as in §13, including the standalone lab page and no workstation UI changes until B.05.8?
10. **Branch naming:** this work lives on `feature/xen-sound`, mirrored on the session branch `claude/friendly-shannon-xni1sc` (see README). Confirm which should be authoritative for future pushes.
