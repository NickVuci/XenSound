// Public entry point: the synthesis layer (additive, FM, PM, sample and hybrid engines, spectra,
// dissonance, modulation, mixing, the factory bank). Importing it registers its engines with the shell.
// Apps import XenSound only through its six entry points, by name; every other file is internal and may
// change without notice (tests/api.test.mjs).
export * from './synthesis/index.mjs';
export {projectCostTimeline} from './synthesis/cost-timeline.mjs';
export {calibrateDevice, loadCalibration, calibrationInstrument, CALIBRATION_KEY} from './synthesis/calibrate.mjs';
export {PLAYBACK_PROFILES, profileSettings, applyProfile} from './synthesis/profiles.mjs';
