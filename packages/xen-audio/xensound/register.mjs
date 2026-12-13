// Side-effect module: registers the xensound definitions, engines and the B.05.6 expression handler
// with the shared voice shell (decision D-025). Importing xen-audio/xensound/index.mjs does this.
import {registerDefinition, registerEngine} from '../sound/registry.mjs';
import {XENSOUND_DEFINITIONS} from './definitions.mjs';
import {ADDITIVE_ENGINE} from './engines/additive.mjs';
import {FM_ENGINE, PM_ENGINE} from './engines/operators.mjs';
import {SAMPLE_ENGINE} from './engines/sample.mjs';
import {registerExpression} from './modulation.mjs';
import {HYBRID} from './hybrid/definition.mjs';
import {HYBRID_ENGINE} from './hybrid/engine.mjs';

for (const d of [...XENSOUND_DEFINITIONS, HYBRID]) registerDefinition(d);
for (const e of [ADDITIVE_ENGINE, FM_ENGINE, PM_ENGINE, SAMPLE_ENGINE, HYBRID_ENGINE]) registerEngine(e);
registerExpression();
export const XENSOUND_REGISTERED = true;
