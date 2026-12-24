// Public entry point: XenCore projects, played and rendered with XenSound.
//
// A project (`xencore/project`) says which instrument each note plays, but only XenSound knows what an
// instrument is. Importing this file gives XenCore those rules, so import it before opening a project:
// from then on a project with an impossible instrument, automation lane or mix is refused, not loaded.
import './project/rules.mjs';

export {definitionAvailable, sampleZones, editInstrument, convertInstrument} from './project/instruments.mjs';
export {hasProjectAsset, projectSoundReport, playableInstrument, soundPlayback} from './project/playback.mjs';
export {createTrackMix} from './project/track-mix.mjs';
export {renderSong} from './project/render.mjs';
