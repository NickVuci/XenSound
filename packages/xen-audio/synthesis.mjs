// Public entry point: the synthesis layer (additive, FM, PM, sample and hybrid engines, spectra,
// dissonance, modulation, mixing, the factory bank). Importing it registers its engines with the shell.
// Apps import XenSound only through index.mjs, instruments.mjs, synthesis.mjs, offline.mjs, analysis.mjs
// and project.mjs; every other file is internal and may change without notice (tests/api.test.mjs).
export * from './xensound/index.mjs';
export {projectCostTimeline} from './xensound/cost-timeline.mjs';
export {calibrateDevice, loadCalibration, calibrationInstrument, CALIBRATION_KEY} from './xensound/calibrate.mjs';
export {PLAYBACK_PROFILES, profileSettings, applyProfile} from './xensound/profiles.mjs';
