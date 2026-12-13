// Shared voice stage for xensound engines: the B.05.2 amplitude envelope semantics (D-017: E(t) =
// ADS(t) × R(t − release), curvature as sampled linear ramps), musical release for held voices, and
// the stop rule (sources stop at release + amp.release + STOP_MARGIN). Cancellation stays with the
// shell's 60 ms gate (D-011).
import {envelopeFrom, planEnvelope, planRelease} from '../../sound/envelope.mjs';
import {applyPlan} from '../trajectory.mjs';

export const STOP_MARGIN = 0.01;
export const RETUNE_TIME_CONSTANT = 0.008;

/** Build amp (ADS × gainScale) -> rel (R) -> destination. Returns {input, nodes, stopAt, releaseAt(t)}. */
export function envelopeStage({context, destination, values, at, release, gainScale}) {
  const env = envelopeFrom(values, 'amp');
  const amp = context.createGain(), rel = context.createGain();
  amp.gain.value = 0;
  rel.gain.value = 1;
  amp.connect(rel);
  rel.connect(destination);
  const releaseAt = release === null ? null : release - at;
  const ampEnd = Math.max(env.attack + env.decay, releaseAt ?? 0) + (releaseAt === null ? 0 : env.release);
  applyPlan(amp.gain, planEnvelope(env, {end: ampEnd, scale: gainScale}), at);
  if (releaseAt !== null) applyPlan(rel.gain, planRelease(env, releaseAt), at);
  return {
    input: amp, nodes: [amp, rel], env,
    stopAt: release === null ? null : release + env.release + STOP_MARGIN,
    /** Musical release of a held voice at audio time t; returns the stop time. */
    releaseAt(t) {
      const r = Math.max(t, at) - at;
      rel.gain.cancelScheduledValues(at + r);
      applyPlan(rel.gain, planRelease(env, r), at);
      return at + r + env.release + STOP_MARGIN;
    }
  };
}

/** Clean up partially built nodes on failure (the shell then rejects the whole batch). */
export function discard(sources, nodes) {
  for (const s of sources) { try { s.stop(); } catch {} }
  for (const n of nodes) { try { n.disconnect(); } catch {} }
}

/** Phase-offset sine as a PeriodicWave: sin(ωt + φ) = sinφ·cos ωt + cosφ·sin ωt, amplitude exactly 1. */
export function phaseWave(context, resources, phase) {
  return resources.cache('xs-phase:' + phase, () => context.createPeriodicWave(
    new Float32Array([0, Math.sin(phase)]), new Float32Array([0, Math.cos(phase)]), {disableNormalization: true}));
}
