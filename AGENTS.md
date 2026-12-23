# Working on XenSound

For people and coding assistants. If something here stops being true, fix it in the same pull request.

## What this repository owns

Everything that makes or measures sound: voices, instruments, synthesis, modulation, mixing, the output
stage, offline rendering, audio analysis, and the two lab pages. The engine takes frequencies in Hz and times
in seconds, and knows nothing about notes or scales.

One entry point, `project`, plays a XenCore project and renders it to WAV, and tells XenCore what a valid
instrument is. Nothing else here may depend on it.

Elsewhere: tuning maths, notes, rhythm, playback position and the project file are in
[XenCore](https://github.com/NickVuci/XenCore), the piano roll is in [XenRoll](https://github.com/NickVuci/XenRoll),
and the app around it is in [XenStudio](https://github.com/NickVuci/XenStudio).

## What it may import

Only XenCore, as the package `xencore`. It is a peer dependency, so an app and XenSound share one copy; the
version tests run with is pinned under `devDependencies`. Never XenRoll, XenStudio, a lesson or any other app,
and no other npm package at run time.

## Rules

- **The six entry points are the API** (`engine`, `instruments`, `synthesis`, `offline`, `analysis`, `project`):
  one file each in `src/`, with its parts in the folder of the same name.
  `tests/api-surface.json` freezes what they export. Changing it is a deliberate API change: say so in
  the changelog.
- **Sound never changes by accident.** Don't widen a tolerance, regenerate a calibration or drop a check
  to get a change through. If a number should move, say why in the pull request and record it in
  [docs/DECISIONS.md](docs/DECISIONS.md).
- **Every frequency plays as given.** No rounding to a scale, a MIDI note or twelve equal steps.
- **No feature without an app that needs it** ([docs/STATUS.md](docs/STATUS.md), Scope).
- **`docs/` says what is true now.** Update the page that covers your change. What you did and how you tested it
  goes in the pull request, not in a new file.

## Test

```sh
npm ci
npm test                                    # Node suites, about 10 seconds
npx playwright install chromium             # once
npm run build:site && npm run test:browser  # every browser suite, in Chromium
npm run test:nightly                        # the long renders; also runs every night
```

## Ship

Work on a branch and open a pull request; don't push to `main`. CI runs everything in Chromium, Firefox
and WebKit (about 4 minutes). Merge when it is green. Merging publishes the lab and the library at
<https://nickvuci.github.io/XenSound/>, after the same tests pass again on `main`.

If a file that apps install changed, the merge also gets a version tag: `v0.4.0`, then `v0.4.1` and so on by
itself. When a change breaks apps (a public name removed or renamed, or a different sound), raise the second
number of `version` in `package.json` in the same pull request, and the next tag is `v0.5.0`.

XenStudio keeps the tag it is pinned to until its own `package.json` is changed.
