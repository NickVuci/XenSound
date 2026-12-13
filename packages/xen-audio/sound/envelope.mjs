// B.05.2 envelope definition and test oracle. Pure: no DOM, no Web Audio.
//
// Definition (event-relative seconds t >= 0, optional musical release time r):
//   E(t) = ADS(t) * R(t - r)
// ADS rises 0 -> 1 over `attack`, falls 1 -> sustain over `decay`, then holds sustain.
// R falls 1 -> 0 over `release` from r (R = 1 before r, 0 after r + release).
// The product form defines a release from any stage (attack, decay or sustain) without
// cancelling automation. Each segment has a curvature c in [-1, 1]:
//   w(u) = u                                  (c = 0, linear)
//   w(u) = (1 - e^(-k u)) / (1 - e^(-k)), k = 6c (c > 0: fast start, RC-like; c < 0: slow start)
// Scheduling renders curved segments as CURVE_STEPS linear ramps through exact samples of E.
export const CURVE_K = 6;
export const CURVE_STEPS = 48;

export function shape(u, c) {
  if (!(u > 0)) return 0;
  if (u >= 1) return 1;
  if (c === 0) return u;
  const k = CURVE_K * c;
  return (1 - Math.exp(-k * u)) / (1 - Math.exp(-k));
}

const segment = (a, b, c, u) => a + (b - a) * shape(u, c);

/** @typedef {{attack:number,attackCurve:number,decay:number,decayCurve:number,sustain:number,release:number,releaseCurve:number}} Envelope */

export function envelopeFrom(values, prefix) {
  const get = name => values[prefix + '.' + name];
  return Object.freeze({attack: get('attack'), attackCurve: get('attackCurve'), decay: get('decay'),
    decayCurve: get('decayCurve'), sustain: get('sustain'), release: get('release'), releaseCurve: get('releaseCurve')});
}

export function adsValue(env, t) {
  if (!(t > 0)) return 0;
  if (t < env.attack) return segment(0, 1, env.attackCurve, t / env.attack);
  const d = t - env.attack;
  if (d < env.decay) return segment(1, env.sustain, env.decayCurve, d / env.decay);
  return env.sustain;
}

export function releaseValue(env, tau) {
  if (!(tau > 0)) return 1;
  if (tau >= env.release) return 0;
  return segment(1, 0, env.releaseCurve, tau / env.release);
}

/** The oracle: E(t) for event-relative t; releaseAt null means not yet released. */
export function envelopeValue(env, t, releaseAt = null) {
  // Compare absolute times so that t = releaseAt + release is exactly silent despite rounding.
  if (releaseAt !== null && t >= releaseAt + env.release) return 0;
  return adsValue(env, t) * (releaseAt === null ? 1 : releaseValue(env, t - releaseAt));
}

/** Seconds after musical release until the envelope reaches zero. */
export const tailSeconds = env => env.release;

function plan(fn, breakpoints, end, isLinear) {
  const times = [...new Set(breakpoints.filter(t => t > 0 && t < end).concat([0, end]))].sort((a, b) => a - b);
  const points = [{t: 0, v: fn(0)}];
  for (let i = 1; i < times.length; i++) {
    const a = times[i - 1], b = times[i];
    if (!(b > a)) continue;
    const steps = isLinear(a, b) ? 1 : CURVE_STEPS;
    for (let s = 1; s <= steps; s++) {
      const t = s === steps ? b : a + (b - a) * s / steps;
      points.push({t, v: fn(t)});
    }
  }
  return points;
}

/**
 * Ramp plan for E(t) * scale from t = 0 to `end` (event-relative seconds).
 * Returns [{t, v}]: set the first value at t=0, then linear-ramp to each later point.
 * With releaseAt null the plan covers ADS only (the release is applied separately).
 */
export function planEnvelope(env, {end, releaseAt = null, scale = 1}) {
  if (!(end > 0)) throw new RangeError('Envelope plan needs a positive end.');
  const a = env.attack, d = a + env.decay;
  const fn = t => scale * envelopeValue(env, t, releaseAt);
  const breaks = [a, d];
  if (releaseAt !== null) breaks.push(releaseAt, releaseAt + env.release);
  // Breakpoints guarantee that no interval straddles a segment boundary.
  const adsLinear = (x, y) => (y <= a && env.attackCurve === 0) || (x >= a && y <= d && env.decayCurve === 0) || x >= d;
  const isLinear = (x, y) => {
    if (releaseAt === null || y <= releaseAt) return adsLinear(x, y);
    if (x >= releaseAt + env.release) return true;          // identically zero
    return x >= d && env.releaseCurve === 0;                // constant sustain times a linear release
  };
  return plan(fn, breaks, end, isLinear);
}

/** Ramp plan for the release factor alone, R(t - releaseAt), from releaseAt to releaseAt + release. */
export function planRelease(env, releaseAt) {
  const fn = t => t >= releaseAt + env.release ? 0 : releaseValue(env, t - releaseAt);
  const steps = env.releaseCurve === 0 ? 1 : CURVE_STEPS;
  const points = [{t: releaseAt, v: 1}];
  for (let s = 1; s <= steps; s++) {
    const t = s === steps ? releaseAt + env.release : releaseAt + env.release * s / steps;
    points.push({t, v: fn(t)});
  }
  return points;
}
