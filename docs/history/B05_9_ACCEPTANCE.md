# B.05.9 integrated acceptance

## Musical project set

Run `npm run build:web` and then `node apps/workstation/tests/generate-xensound-projects.mjs` from the repository root. Open the files from `dist/xensound-test-projects/` with Xen Workstation. The accompanying manifest identifies the musical examples and instruments.

The eleven projects cover freeform curves, 12-EDO, 22-EDO, just intonation, MOS, 13 equal divisions of the tritave, concurrent references, mixed pitch and time anchors, Xen Rhythm with variable tempo, a 200-event polyphonic workload, and exact quarter-comma meantone. The sound assignments exercise harmonic and inharmonic spectra, native subtractive and worklet instruments, event/absolute/rhythmic automation, and compensated effects. The generator verifies canonical round trips and asserts that sound changes leave the musical data byte-identical.

## Automated checks

- `npm run verify -- --unit` runs the 4,000-operation integrated oracle, 3,000-operation sound oracle, transport and persistence checks.
- `npm run verify -- --browser` tests the workstation in Chromium, Firefox and WebKit using the existing native audio prerequisite. The XenSound checks compare transport and directly scheduled PCM, check dry/compressed timing within one sample and verify Stop during an audible effect tail. They render the opening 1.25 seconds of each acceptance project and check audible finite output within the protector ceiling.
- Served and portable UI checks use a 360 px viewport to exercise preset assignment, shared undo/redo, level, automation, spectrum labels, sample relinking and playback.
- The XenSound cost workflow measures OVE on all three engines. Mixer effects draw from the same OVE budget as scheduled voices. A rejected batch allocates no voices.

## Listening and physical hardware

**Owner listening and physical Safari, iOS and Android testing have not been performed.** Automated desktop WebKit and a narrow viewport are listed with browser results.

For listening, choose two presets per passage and use the same output device and fixed master level throughout the trial. Record any level matching applied before the trial. Randomize or counterbalance the presentation order. Where practical, run blind A/B or ABX comparisons. Record the browser, OS, sample rate, device and participant experience along with the anonymous raw scores. Rate attack and release, pitch stability, register consistency, polyphonic clarity, and tuning–timbre fit independently. For the rhythm project, include a tempo-region seek and a Stop during the tail. For the physical devices, check touch controls, headphone/speaker routing and interrupted audio resume, and record the device and OS version. Keep these observations separate from PCM and cost measurements.
