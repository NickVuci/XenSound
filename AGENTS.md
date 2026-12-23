# Working on XenSound

For people and coding assistants. If something here stops being true, fix it in the same pull request.

## What this repository owns

Everything that makes or measures sound: voices, instruments, synthesis, modulation, mixing, the output
stage, offline rendering, audio analysis, and the two lab pages. It takes frequencies in Hz and times in
seconds, and knows nothing about notes, scales or projects.

Elsewhere: tuning maths, notes, rhythm and playback position are in
[XenCore](https://github.com/NickVuci/XenCore); the piano roll and the app around it are in
[XenStudio](https://github.com/NickVuci/XenStudio).

## What it may import

Only XenCore's maths (`packages/xen-math`), copied in at install from the commit pinned in
`package.json`. Never XenStudio, a lesson or any other app, and no npm package at run time.

## Rules

- **The five entry points are the API** (`index`, `instruments`, `synthesis`, `offline`, `analysis`).
  `tests/api-surface.json` freezes what they export. Changing it is a deliberate API change: say so in
  the changelog.
- **Sound never changes by accident.** Don't widen a tolerance, regenerate a calibration or drop a check
  to get a change through. If a number should move, say why in the pull request and record it in
  [docs/DECISIONS.md](docs/DECISIONS.md).
- **Every frequency plays as given.** No rounding to a scale, a MIDI note or twelve equal steps.
- **No feature without an app that needs it** ([docs/STATUS.md](docs/STATUS.md), Scope).

## Test

```sh
npm ci
npm test                                    # Node suites, about 10 seconds
npx playwright install chromium             # once
npm run build:site && npm run test:browser  # every browser suite, in Chromium
```

## Ship

Work on a branch and open a pull request; don't push to `main`. CI runs everything in Chromium, Firefox
and WebKit (about 4 minutes). Merge when it is green. Merging publishes the lab and the library at
<https://nickvuci.github.io/XenSound/>, after the same tests pass again on `main`.

XenStudio keeps the XenSound commit it is pinned to until its own `package.json` is changed.
