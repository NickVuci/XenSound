// Playback profiles (audit 2026-12-13, G-3.3). A profile is a named set of engine settings: the OVE
// budget (a fraction of this device's calibrated live capacity, G-0.5), the context's latency hint,
// and the overload policy (G-3.1). 'standard' is XenSound's defaults and stays the default: nothing
// changes until the user picks another profile. Profiles do not touch synthesis (oversampling is
// unchanged until adaptive oversampling, G-4.4, exists), so a profile never changes how a note sounds;
// it changes how much is admitted, the output buffering, and what happens over budget.
export const PLAYBACK_PROFILES = Object.freeze({
  standard: Object.freeze({label: 'Standard', capacityFactor: null, budget: 512, latencyHint: 'interactive', overloadPolicy: 'stop',
    description: 'XenSound defaults: 512 OVE budget, interactive latency, playback stops when a window exceeds the budget.'}),
  balanced: Object.freeze({label: 'Balanced', capacityFactor: 0.75, latencyHint: 'balanced', overloadPolicy: 'stop',
    description: 'Budget 75% of this device\'s calibrated capacity; the browser\'s balanced buffer size; stops over budget.'}),
  'max-fidelity': Object.freeze({label: 'Maximum fidelity', capacityFactor: 0.6, latencyHint: 'playback', overloadPolicy: 'stop',
    description: 'Budget 60% of calibrated capacity and the largest output buffer, for the fewest dropouts; more delay between the transport and what you hear; stops over budget.'}),
  'low-latency': Object.freeze({label: 'Low latency', capacityFactor: 0.5, latencyHint: 'interactive', overloadPolicy: 'stop',
    description: 'The smallest output buffer, for live input and auditioning; budget 50% of calibrated capacity, because small buffers leave less headroom; stops over budget.'}),
  mobile: Object.freeze({label: 'Mobile', capacityFactor: 0.5, latencyHint: 'playback', overloadPolicy: 'steal-releases',
    description: 'Budget 50% of calibrated capacity and a large buffer; over budget, the oldest releasing voices end early and notes that still do not fit are skipped, every one reported.'}),
  offline: Object.freeze({label: 'Offline', capacityFactor: null, budget: 1e6, latencyHint: null, overloadPolicy: 'stop',
    description: 'Exports and other offline renders: no live budget (they are not bound to real time).'})
});

/**
 * Engine settings for a profile: {profile, budget, latencyHint, overloadPolicy, calibrated, note}.
 * Calibrated profiles need a calibration (calibrateDevice / loadCalibration); without one they fall back
 * to the standard budget and say so in `note`. Budgets are rounded and kept within [64, 1e6] OVE.
 */
export function profileSettings(profileId, calibration = null) {
  const profile = PLAYBACK_PROFILES[profileId];
  if (!profile) throw new RangeError('Unknown playback profile ' + profileId + '.');
  const out = {profile: profileId, latencyHint: profile.latencyHint, overloadPolicy: profile.overloadPolicy, calibrated: false, note: null};
  if (profile.capacityFactor === null) return {...out, budget: profile.budget};
  const capacity = calibration?.capacityOVE;
  if (!Number.isFinite(capacity) || capacity <= 0)
    return {...out, budget: PLAYBACK_PROFILES.standard.budget, note: 'Not calibrated: using the standard 512 OVE budget. Calibrate this device to size it.'};
  return {...out, calibrated: true, budget: Math.min(1e6, Math.max(64, Math.round(capacity * profile.capacityFactor)))};
}

/** Apply profile settings to an engine. Returns true when the audio context will be replaced (latency). */
export function applyProfile(engine, settings) {
  engine.setBudget(settings.budget);
  engine.setOverloadPolicy(settings.overloadPolicy);
  return settings.latencyHint ? engine.setLatencyHint(settings.latencyHint) : false;
}
