// B.05.3 nominal-pitch trajectories and smooth per-partial Nyquist culling. Pure.
//
// The voice shell passes the remaining nominal trajectory as {hz, points}: hz at the voice start and
// points [{offsetSeconds, hz}] relative to it, joined by exponential (log-linear) segments and held
// after the last point. This is the same contract and the same law as scheduleFrequencyVoices.
//
// Nyquist taper (decision D-026). A component at frequency f has gain
//   g(f) = 1                                    f <= a·fs
//        = (1 + cos(π (f − a·fs) / ((b − a)·fs))) / 2   a·fs < f < b·fs
//        = 0                                    f >= b·fs
// with a = 0.40 and b = 0.45 by default (the brief's taper ending by 0.45·fs). g is a smooth function
// of frequency, so along a glide each partial fades continuously instead of being dropped; nothing is
// left above b·fs, which keeps a 0.05·fs guard band (≈ 182 cents at the top) below Nyquist for
// acoustic pitch offsets such as vibrato.

export const TAPER_DEFAULT = Object.freeze({start: 0.40, end: 0.45});
export const TAPER_STEPS = 32;

export function taperGain(f, sampleRate, start = TAPER_DEFAULT.start, end = TAPER_DEFAULT.end) {
  const a = start * sampleRate, b = end * sampleRate;
  if (f <= a) return 1;
  if (f >= b) return 0;
  return (1 + Math.cos(Math.PI * (f - a) / (b - a))) / 2;
}

/** Nominal frequency at event-relative time t (seconds since the voice start). */
export function nominalAt(hz, points, t) {
  let t0 = 0, h0 = hz;
  for (const p of points ?? []) {
    if (t <= p.offsetSeconds) {
      const span = p.offsetSeconds - t0;
      return span > 0 ? h0 * (p.hz / h0) ** ((t - t0) / span) : p.hz;
    }
    t0 = p.offsetSeconds; h0 = p.hz;
  }
  return h0;
}

/** Highest nominal frequency the trajectory reaches. */
export const peakNominal = (hz, points) => Math.max(hz, ...(points ?? []).map(p => p.hz));
export const lowestNominal = (hz, points) => Math.min(hz, ...(points ?? []).map(p => p.hz));

/**
 * Ramp plan [{t, v}] for scale · g(ratio · f0(t)) from t = 0 to `end` (event-relative). Times where
 * the partial crosses the taper band edges are found analytically on each exponential segment; inside
 * the band the plan samples the exact taper at TAPER_STEPS points per crossing, joined by linear ramps.
 * Outside the band the gain is constant, so a static voice gets a single point.
 */
export function taperPlan({ratio, hz, points, end, sampleRate, start = TAPER_DEFAULT.start, stop = TAPER_DEFAULT.end, scale = 1}) {
  const a = start * sampleRate / ratio, b = stop * sampleRate / ratio;   // band edges in nominal Hz
  const g = f => scale * taperGain(f * ratio, sampleRate, start, stop);
  const knots = [{t: 0, hz}, ...(points ?? []).map(p => ({t: p.offsetSeconds, hz: p.hz}))].filter(k => k.t <= end);
  if (knots[knots.length - 1].t < end) knots.push({t: end, hz: nominalAt(hz, points, end)});
  const out = [{t: 0, v: g(hz)}];
  for (let i = 1; i < knots.length; i++) {
    const k0 = knots[i - 1], k1 = knots[i];
    const span = k1.t - k0.t;
    if (!(span > 0)) continue;
    const times = new Set([k1.t]);
    const lo = Math.min(k0.hz, k1.hz), hi = Math.max(k0.hz, k1.hz);
    if (k0.hz !== k1.hz && hi > a && lo < b) {
      // Portion of the segment inside the band, as fractions u of the segment (log-linear in time).
      const u = f => Math.log(f / k0.hz) / Math.log(k1.hz / k0.hz);
      const ua = Math.min(1, Math.max(0, u(Math.max(lo, a)))), ub = Math.min(1, Math.max(0, u(Math.min(hi, b))));
      const u0 = Math.min(ua, ub), u1 = Math.max(ua, ub);
      for (let s = 0; s <= TAPER_STEPS; s++) times.add(k0.t + span * (u0 + (u1 - u0) * s / TAPER_STEPS));
    }
    for (const t of [...times].sort((x, y) => x - y)) if (t > out[out.length - 1].t) out.push({t, v: g(nominalAt(hz, points, t))});
  }
  // Collapse runs of equal values (keeps the plan short for static and out-of-band voices).
  return out.filter((p, i) => i === 0 || i === out.length - 1 || !(p.v === out[i - 1].v && p.v === out[i + 1].v));
}

/** Apply a plan with setValueAtTime + linear ramps (the same rule as the B.05.2 envelopes). */
export function applyPlan(param, plan, base) {
  param.setValueAtTime(plan[0].v, base + plan[0].t);
  for (let i = 1; i < plan.length; i++) param.linearRampToValueAtTime(plan[i].v, base + plan[i].t);
}

/** Schedule a frequency parameter on the nominal trajectory times `factor` (exact exponential ramps). */
export function scheduleTrajectory(param, hz, points, at, factor = 1) {
  param.value = hz * factor;
  param.setValueAtTime(hz * factor, at);
  for (const p of points ?? []) param.exponentialRampToValueAtTime(p.hz * factor, at + p.offsetSeconds);
}

/** Event-relative end of the nominal trajectory (last knot), 0 for a static pitch. */
export const trajectoryEnd = points => (points?.length ? points[points.length - 1].offsetSeconds : 0);
