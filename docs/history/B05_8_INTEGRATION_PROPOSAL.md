# B.05.8 — Lab audit and workstation integration proposal

Status: **Approved as recommended** (owner, 2026-12-05: "approve all recommendations, proceed with B.05.8"; D-035). Every §12 recommendation was accepted, Q9 being D-034. Implementation follows the §13 sequence (B.05.8a–e); progress and evidence are in [PROGRESS](PROGRESS.md).

The audit below describes the state at the time of the proposal (before any integration).

## 1. What exists today (audit)

### 1.1 XenSound layer and lab (B.05.2–B.05.7)

| Capability | Where | Readiness for integration |
|---|---|---|
| Instrument instances: frozen, validated snapshots with preset provenance (D-006) | `sound/instrument.mjs` (`instantiate`, `editInstance`, `differences`, `validateInstance`) | Ready. Instances are JSON-safe plain data; `validateInstance` rejects and never repairs |
| Definitions and engines: basic oscillator, subtractive, additive (native/worklet), FM, PM, sample | `sound/`, `xensound/definitions.mjs`, `xensound/engines/*` | Ready. Each engine has `engineId` and `engineVersion`, a cost function and a tail function |
| Scheduled instrument voices | `audio.scheduleInstrumentVoices(batch, {groupId, revision})` | Ready. Same contract as `scheduleFrequencyVoices`, plus `{instrument, dynamic, expression?, seed?, busId?}`. Batch admission is atomic (capacity and OVE budget) |
| Held voices (draw preview) | `audio.startInstrumentVoice(hz, instrument, options)` | Ready. Release is the musical tail; cancel is the 60 ms fade (D-011) |
| Worklet preparation | `prepareInstruments(engine, instruments)` | Ready. Must run before the transport anchor; see §6.3 |
| Expression (D-030) | `xensound/modulation.mjs` | Pure functions and transformation rules exist. Absolute and rhythmic lanes need `realiseLane(onset, tempoMap)` |
| Mixer (D-031) | `xensound/mixer.mjs` `createMixer` | Exists; it reports `tailSeconds()`, `latencySeconds()`, `costOVE` and the pitch-altering labels |
| Assets (D-012, D-029) | `xensound/assets.mjs` | Exists. A run-time registry keyed by SHA-256, with licence records; nothing is bundled |
| Spectral Studio | `lab/studio.html` | A standalone lab with no workstation connection. It already holds most of the advanced editor (§8.2) |
| Lab (B.05.2) | `lab/index.html` | Preset audition and parameter editing for the B.05.2 instruments |

Audit findings that affect integration:

1. **Instances are self-contained.** A project can store the snapshot and play it without the preset library. This is D-006 working as intended.
2. **No engine reads the clock or the project.** Engines see a nominal Hz trajectory, onset and release, dynamic, seed and expression. The transport keeps sole ownership of time.
3. **Seeds default to `voiceId`.** Event IDs are stable across edits (B.03 identity), so random modulation and chorus seeds are reproducible from the project alone.
4. **The layer is not small.** `xensound/` plus the xen-math exact API is a few hundred kilobytes of source. The portable single-file workstation would grow by that amount (§10).
5. **Studio levels for constructed spectra are a formula, not a measurement** ([B05_3 §6](B05_3_ACCEPTANCE.md#6-limitations-and-open-items)). The workstation must label them the same way.
6. **Integer-ratio FM on native nodes is engine-dependent in level** (D-033: Firefox −2.96 dB for a two-pair 1:1 design). The keys preset therefore moved to the PM worklet (bit-identical in every engine). A project using a user-made integer-ratio FM instrument can sound up to a few dB different between browsers; the advanced editor should say so for integer ratios.

### 1.2 The workstation audio path today

| Step | Code | Behaviour |
|---|---|---|
| Model event | `xen-music` | `{id, start, duration, amplitude, pitchCurve}` (seconds, or beats through the tempo map) |
| Conversion | `xen-music/audio-events.mjs` `toAudioEvents(project, {fromSeconds})` | `{voiceId: event.id, onsetAudioSeconds, releaseAudioSeconds, gain: event.amplitude, frequencyHz \| pitchCurve}` |
| Scheduling | `xen-transport/index.mjs` | Look-ahead 0.25 s and a 25 ms pump; batches go to `audio.scheduleFrequencyVoices(batch, {groupId, revision})`. End = max `releaseAudioSeconds` (no tails) |
| Draw preview | `app.mjs` | `audio.startVoiceHz(hz, {groupId: 'draw', gain: .10})` |
| Persistence | `pitch-envelope.mjs`, `pitch-document.mjs` | `xen-workstation-project-v1`, with top-level keys exactly `format, pitchContext, music, rhythm`. The strict parser rejects unknown keys |
| Recovery | `transactional-recovery.mjs`, `indexed-recovery-store.mjs` | `xen-recovery-v1` stores the complete project wire string (IndexedDB compare-and-swap) |
| History | `xen-music/history.mjs` `createEditHistory` | Immutable normalised snapshots, labelled transactions, limit 64. The app's undo/redo wrap it |
| Regression oracle | `apps/workstation/tests/integrated-oracle.test.mjs` | A seeded run of at least 4000 operations covering tonal, rhythm, dependency, transform, history, load, save and recovery |

## 2. Principles

1. **Musical identity is untouched.** The `music` and `rhythm` sections, event IDs, `pitchCurve` and every exact value keep their current schema and bytes. Sound is a sidecar keyed by event ID (D-007). No sound edit can change a nominal pitch (D-009).
2. **A project sounds as it was saved.** Instances are stored as resolved snapshots (D-006). Library updates never change a project.
3. **Nothing is lost silently.** Unknown engines, versions and missing assets load visibly, with a loss report. The data round-trips verbatim.
4. **The default sounds like today.** A project with no `sound` section plays exactly as it does now, through the existing Hz path and its PCM, byte for byte.
5. **One history.** Sound edits are transactions in the same undo history as musical edits.

## 3. Assignment and identity

| Concept | Proposal |
|---|---|
| Instrument instance | `{instanceId, name, definition: {engineId, engineVersion}, values, provenance: {presetId?, presetVersion?, derivedFrom?, edited}}`. This is the current `instantiate` output, unchanged |
| Instance ID | `ID` grammar from `sound/instrument.mjs`, unique within the project. Generated `i1`, `i2`, … |
| Project default | `sound.defaultInstrument`: an instance ID, or `null` for the built-in basic oscillator (today's sound) |
| Per-event assignment | `sound.events[eventId].instrument`: an instance ID. When absent, the project default applies |
| Per-event dynamic | Derived from the existing `amplitude`. There is no second loudness field (§3.1) |
| Tracks / lanes | Not introduced (§12 Q6). The workstation has no track concept; assignment by selection covers the basic workflow |

### 3.1 Amplitude and dynamic

Today `amplitude` drives the oscillator `gain` directly. The basic workflow must not ask the user to understand two loudness controls. Proposal:
- An instrument voice's `dynamic` is the event's `amplitude`.
- Instruments are calibrated so that at dynamic 0.14 they match the reference sine's RMS (D-008/D-018).
- An event that sounds a certain loudness on the basic oscillator therefore sounds roughly as loud on any calibrated preset.

### 3.2 Event-ID lifecycle

Sound entries follow their events through every musical operation:

| Musical operation | Assignment | Expression (D-030) |
|---|---|---|
| Move, transpose, pitch transform | kept | kept unchanged |
| Duplicate / paste | copied to the new ID | deep-copied |
| Split | both halves keep the instrument | lanes cut with an interpolated knot; modulator phase and random sequence continue |
| Resize | kept | start-anchored resize keeps knots; end-anchored resize shifts them |
| Tempo change | kept | only rhythmic lanes move (realised through the tempo map) |
| Delete | entry removed in the same transaction | removed |
| Undo/redo | restored with the musical state (single snapshot) | restored |

**Invariant, checked on every commit:** every key of `sound.events` is a live event ID, and every referenced instance exists. Orphans are removed in the same transaction that orphaned them, never later.

## 4. Snapshots, provenance and editing

- **Choosing a preset** instantiates a frozen snapshot: `provenance.presetId` and `presetVersion` are set and `edited: false`.
- **Editing parameters** uses `editInstance`. Provenance is kept and `edited: true`. `differences(instance, preset)` drives a "changed from preset" indicator and a "revert to preset" action.
- **A newer library preset** never updates a project. The editor may show "a newer version of this preset exists" with an explicit update action. That action is an undoable transaction.
- **Tuning-derived spectra** stay frozen (D-010). The derivation description is stored inside the spectrum.
  - If the project's tuning changes, the editor shows "derived from a different tuning" through `isDerivationStale`, with an explicit re-derive action.
  - Nothing re-derives automatically.
- **Several events share one instance**, so editing it changes all of them; that is the point of an instance. Making a variant for one event is an explicit "make unique" action (copy to a new instance ID).

## 5. Expression and modulation storage

- Stored per event: `sound.events[eventId].expression = {lanes: [...], modulators: [...]}`, using exactly the validated D-030 objects (`validateLane`, `validateModulator`).
- Time bases are stored as authored: `event`, `absolute` or `rhythmic`. They are realised to event seconds only at conversion time (§6.2), so tempo edits move rhythmic lanes correctly.
- Limits as implemented: 16 modulators and 4096 knots per lane. There is also a project-wide cap, proposed at 262 144 knots, so a file cannot exhaust memory.
- Targets are validated against the assigned engine. If an event is reassigned to an engine without that target (for example `fm.index` on an additive instrument), the lane is **kept but inactive**. The editor shows it as "not used by this instrument". Switching back restores it, and nothing is deleted implicitly (§12 Q5).

## 6. Transport integration

### 6.1 One conversion seam

`toAudioEvents(project, {fromSeconds})` stays pure and unchanged. A new pure function in the workstation (not in `xen-music`, which knows nothing about sound) decorates its output:

```
resolveSound(audioEvents, sound, {tempoMap, registry}) ->
  { frequencyEvents: [...unchanged events whose instrument is the built-in default],
    instrumentEvents: [{...event, instrument: instance, dynamic: event.gain, expression: realised, seed: voiceId, busId?}],
    report: {missing: [...], inactiveLanes: [...]} }
```

Events that resolve to the built-in default keep the existing `scheduleFrequencyVoices` path (D-004). A project without a `sound` section therefore produces exactly today's calls. The 4000-operation oracle and the B.04 transport tests then stay byte-identical by construction.

### 6.2 Transport changes

| Change | Detail |
|---|---|
| Batch split | The pump sends `frequencyEvents` and `instrumentEvents` of the same window in two calls. Both are atomic; if the instrument call throws (budget), the frequency call for that window is already made. **Proposal:** preflight both with the engine's cost check first, so a window is all-or-nothing (§9) |
| Seek | `fromSeconds` works as today. Expression is evaluated from the seek point (lanes are event-relative; `remainingCurve` already handles late entry). LFO phase and random sequence continue as if the voice had started at onset |
| Rhythmic and absolute lanes | Realised per run with the run's tempo map. A tempo edit during playback re-runs conversion through the existing revision mechanism |
| Revision / cancel | Unchanged: `groupId` and `revision` apply to both calls. Stop cancels with the 60 ms gate (D-011) and fires the mixer Stop listeners |

### 6.3 Preparation before the anchor

`audio.prepare()` already runs from the user gesture before the anchor is set. Before the anchor, the transport also awaits:
- `prepareInstruments(engine, usedInstances)`, which loads the worklet modules;
- an asset check, so missing assets are reported before playback rather than mid-run.

Failure leaves the transport `idle` with an explicit message. It never falls back silently.

### 6.4 Latency compensation

The compressor look-ahead (6 ms in Chromium) is reported by `mixer.latencySeconds()`. Proposal:
- Delay every **dry** path by the maximum reported bus latency, so all buses stay aligned.
- Fold the same value into `setAdditionalOutputDelayMs`, so the playhead and metronome remain aligned with what is heard.

This keeps a single anchor and does not shift event onsets in the model. Compensation applies only when a project uses a latency-reporting effect. Otherwise the delay is 0 and nothing changes.

### 6.5 End of playback and tails

Today the end is the maximum `releaseAudioSeconds`. Proposal:
- end = max over events of (release + instrument `tailSeconds`), plus the mixer's `tailSeconds()` for buses that received audio, capped at 30 s.
- The playhead stops at the musical end. Audio continues until the tail end, and only then does the transport return to `idle`.
- Stop at any time cuts tails (D-011, D-031).
- Loop playback (if it is added) would cut tails at the loop point. That is out of scope.

### 6.6 Draw preview and metronome

- Draw preview uses `startInstrumentVoice(hz, instanceOf(selection or default), {dynamic: .10})`. With the default instrument it keeps `startVoiceHz`, so the preview stays unchanged.
- The metronome keeps its own Hz clicks and is not affected by instruments.

## 7. Routing and mixing

- `sound.mix = {buses: [...], returns: [...]}` uses exactly the validated `createMixer` description (D-031).
- Each instance may name a `busId`; voices without one keep the direct path.
- One mixer exists per run. It is created at prepare time and disposed at Stop/end, so effect tails never leak between runs.
- Pitch-altering effects (chorus, modulated delay) carry a visible label in the mixer UI, because they move the acoustic pitch away from the nominal pitch.
- The mixer is advanced-only (§8). The basic workflow has no buses.

## 8. User workflows

### 8.1 Basic (no synthesis knowledge needed)

1. An **instrument picker** in the toolbar, showing the default and the current selection. It holds the calibrated presets grouped by character (Simple, Keys, Plucked, Bells and bars, Pads, Spectral), each with a one-line description and a **preview** button.
2. Assigning to a selection is one undoable transaction ("Set instrument: FM bell (12 events)").
3. A per-instance **level** control (dB, ±12) for balance only. Everything else is hidden.
4. **Missing instruments and assets** show a banner (§9.2) with "Use default for these events" and "Locate asset…" actions.

Nothing in the basic workflow mentions partials, operators, indices or buses.

### 8.2 Advanced (separate panel, opened explicitly)

- **Instrument editor:** the Spectral Studio's controls, embedded as a panel. These are engine-specific parameters, the partial table, and the S1–S7 sources with derivation status and an explicit re-derive action.
  - Visualisations carry a label for what they show: measured spectra are "measured (rendered offline)", Bessel and partial lines are "theory", and dissonance curves are "model: Sethares 1993, product weighting" (D-014).
- **Expression lanes** sit under the piano roll for the selected event, with law and time-base selectors.
- The **mixer** panel.
- A **cost readout:** voices and OVE used vs budget, effect cost, and the reason for any rejected window.

## 9. Budget, missing data and failure

### 9.1 Cost

- Voice cost stays as implemented: OVE per voice, atomic admission, budget 512 (D-013).
- Effects: **proposal** — charge each bus's `costOVE` once against the same budget when the mixer is created, so a heavy reverb visibly reduces voice headroom instead of overloading the device silently (§12 Q7).
- Rejection is explicit. The transport stops with "This passage needs N OVE; the budget is 512". It never drops voices.

### 9.2 Missing instruments, versions and assets

| Situation on load | Behaviour |
|---|---|
| Unknown `engineId` or a newer `engineVersion` | The instance is kept verbatim and marked unavailable. Its events play with the default instrument and a visible banner lists them. Save writes the instance back unchanged |
| Instance fails validation (corrupt file) | The load is rejected with a path (strict parser, as today). No partial repair |
| Sample asset not registered | Events using it are listed. The user can locate the file, which must match the SHA-256 in the manifest exactly, or accept the default instrument for those events. The project never embeds sample data |
| Lane target not supported by the assigned engine | The lane is kept and inactive (§5) |

The **loss report** lists exactly what is not heard as saved: events, instances, assets and lanes. It is shown on load and before playback until resolved. This is the "loss report" of the plan's B.05.8 exit criterion. There is no migration report: under D-022 there are no earlier formats to migrate.

## 10. Serialization

### 10.1 Shape

```json
{
  "format": "xen-workstation-project-v1",
  "pitchContext": { "...": "unchanged" },
  "music":        { "...": "unchanged" },
  "rhythm":       null,
  "sound": {
    "version": 1,
    "defaultInstrument": "i1",
    "instruments": { "i1": { "instanceId": "i1", "name": "FM bell", "definition": {"engineId": "xs-fm", "engineVersion": 1}, "values": {}, "provenance": {} } },
    "events": { "e17": { "instrument": "i1", "expression": { "lanes": [], "modulators": [] } } },
    "mix": { "buses": [], "returns": [] },
    "assets": { "sha256:…": { "frames": 0, "sampleRate": 48000, "license": {"spdx": "CC0-1.0", "holder": "…", "source": "…"} } }
  }
}
```

- `sound` is **optional**. When it is absent, the project is exactly today's project and plays exactly as today.
- Numbers are canonical JSON numbers, and values are validated by the same functions the engines use.
- Exact provenance (spectra) stays as xen-math interval-value keys.

### 10.2 Format version (§12 Q1)

- **Recommended: A** — add the optional `sound` key to `xen-workstation-project-v1`, with its own inner `version`.
  - Every existing file stays valid and byte-identical on re-save when it has no sound.
  - D-022 allows this, because nothing has been released.
  - The strict top-level key list becomes `format, pitchContext, music, rhythm` plus optional `sound`.
- **Alternative: B** — bump to `xen-workstation-project-v2` and reject v1 (D-022 style).
  - This is cleaner for a future reader.
  - It invalidates files the owner may have made since the consolidation, for no benefit.

### 10.3 Validation order and budget

The envelope parser validates `sound` after `music`, because it needs the event IDs. It checks:
- every key of `events` is a live event ID;
- every instrument reference resolves;
- every instance passes `validateInstance`, except unknown engines (§9.2).

The size limits are counted inside the existing document budget: 4096 instances, 262 144 knots, 64 buses.

### 10.4 Recovery

`xen-recovery-v1` stores the complete wire string, so `sound` is recovered with the project with no change to the store. The transactional recovery tests gain sound-carrying documents.

## 11. Undo/redo, regression and tests

- **One history.** The document value given to `createEditHistory` becomes `{project, rhythm, sound}`.
  - Sound edits are labelled transactions ("Set instrument", "Edit FM index", "Add vibrato").
  - Merge-while-dragging uses the existing transaction grouping.
- **4000-operation oracle (plan exit criterion).** "Instrument switching leaves the oracle byte-identical" is implemented as follows:
  1. The existing seeded run is unchanged, and its printed `INTEGRATED_ORACLE` line must stay identical.
  2. A second seeded run interleaves sound operations (assign, edit, expression, delete, split, duplicate) with the same musical operations. It asserts that the `music` and `rhythm` wire bytes after every step equal those of the run without sound operations, and that undo/redo round-trips `sound` exactly.
- **New PCM tests:**
  - a project rendered through the transport with mixed default and instrument events matches the same events scheduled directly;
  - latency compensation aligns dry and compressed buses within one sample;
  - tails end the run at the reported time;
  - Stop silences tails;
  - a missing asset rejects before the anchor.
- **Bundle.** The portable workstation build inlines `xensound/`, which moves the D-024 byte-identity baseline once more, to the integration commit. Alternatively, the layer is loaded lazily as a separate module for the served build, while the portable build stays single-file (§12 Q8).

## 12. Decisions requested

| # | Question | Recommendation |
|---|---|---|
| Q1 | Format: optional `sound` in v1 (A), or v2 with v1 rejected (B)? | **A** |
| Q2 | Is the default instrument for new projects the basic oscillator (today's sound) or a calibrated preset? | Basic oscillator, until listening checks are done |
| Q3 | Is `amplitude` the instrument `dynamic` (one loudness control)? | Yes |
| Q4 | Tails: does playback continue after the musical end until tails finish (cap 30 s)? | Yes; Stop always cuts |
| Q5 | Inactive lanes after reassigning to an engine without the target: keep (shown inactive) or delete? | Keep |
| Q6 | Assignment by selection only, with no track concept, for now? | Yes; tracks are a separate feature |
| Q7 | Effect cost charged to the voice budget? | Yes, once per bus at mixer creation |
| Q8 | Portable build: inline the whole layer (size grows, D-024 baseline moves), or ship a core-only portable build plus an advanced build? | Inline; one portable file |
| Q9 | Cost models and default additive runtime (D-034): `worklet` default, models raised to the three-engine maximum, native additive capped or refused in Firefox? | Yes to all three. The Firefox native additive cost is superlinear, so the budget cannot protect it otherwise |
| Q10 | Should the advanced editor warn when an FM instrument uses integer ratios (level engine-dependent, D-033), or switch such designs to PM automatically? | Warn only; never change the engine implicitly |

## 13. Implementation sequence after approval

Each step ends with tests, PCM in three engines and updated records. As before, nothing proceeds past a failing check.

| Step | Content | Exit |
|---|---|---|
| B.05.8a | `sound` schema, strict parser, writer, size budget and loss report. Headless only | Round-trip and rejection unit tests; files without `sound` are byte-identical on re-save; recovery tests |
| B.05.8b | History integration and lifecycle rules (§3.2); second oracle run | `INTEGRATED_ORACLE` line unchanged; sound-interleaved run byte-identical on `music`/`rhythm` |
| B.05.8c | `resolveSound`, transport batch split, preparation, tails, latency compensation | Transport tests unchanged; new PCM tests (§11) |
| B.05.8d | Basic workflow UI: picker, preview, assignment, level, missing-data banner | Workstation browser tests in three engines; 360 px layout; no page errors |
| B.05.8e | Advanced panel: editor, expression lanes, mixer, cost readout, labels | Browser tests; visualisation labels asserted |
| B.05.9 | Integrated acceptance (plan) | The project set, listening protocol, physical devices or "not tested", full regression |

## 14. Not performed

- Owner listening checks for any preset or spectrum.
- Physical devices: Safari on macOS hardware, iOS, Android.
- Real-time capacity on user hardware. All cost figures are offline, relative and from CI/container machines (D-015).
