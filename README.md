# XenSound

XenSound renders audio for [XenStudio](https://github.com/NickVuci/XenStudio). It owns the Web Audio voice lifecycle, instrument definitions, additive, subtractive, FM, PM, sample and hybrid engines, modulation, effects, mixing and lab tools. Frequency limits and exact spectral calculations come from [XenCore](https://github.com/NickVuci/XenCore). No editor is required.

Use Node.js 22 or newer. From a fresh checkout run `npm ci`, then `npm test` and `npm run build`. Open `dist/xensound-lab/index.html` or `dist/xensound-lab/studio.html` for the portable labs. Browser render tests use `npm run test:render` with `PLAYWRIGHT_MODULE` set to the Playwright entry point.

```js
import { createXenAudioEngine, instruments, synthesis } from './index.mjs';

const audio = createXenAudioEngine({ onError: console.error });
// In a user gesture handler
await audio.prepare();
const note = audio.startVoiceHz(440, { groupId: 'demo', wave: 'sine', gain: 0.1 });
note.release();
```

[Voice API](packages/xen-audio/README.md) · [Engine specifications and acceptance records](docs/xensound/README.md)

## Development

Edit the engine in `packages/xen-audio`. The npm lockfile pins XenCore by Git commit and archive integrity. Installation stages only its math entry points and generated browser library at ignored paths for native ES module loading. Change the commit URL in package.json and run `npm install` to update the pin. Commit both manifests together. XenStudio separately pins this engine and supplies the same math modules.

[Earlier history in XenCore](https://github.com/NickVuci/XenCore/tree/c73a77e0e0b786eff26a3fd29f3074281a7e2214/packages/xen-audio)
