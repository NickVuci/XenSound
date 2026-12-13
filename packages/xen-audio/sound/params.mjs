// B.05.2 XenSound parameter specifications. Pure: no DOM, no Web Audio.
// Values outside a parameter's validity range are rejected, never clamped.
export const PARAMETER_UNITS = Object.freeze(['hz', 'ratio', 'cents', 'seconds', 'gain', 'normalized',
  'shape', 'q', 'enum', 'harmonics', 'data']);
export const MAX_HARMONICS = 256;

const freeze = Object.freeze;
const PATH = /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)*$/;

/**
 * @param {{path:string,label:string,unit:string,range?:[number,number],default:any,
 *   scale?:'linear'|'log'|'db',interpolation?:'linear'|'log'|'db'|'step',rate?:'init'|'k'|'a',
 *   frequencyReference?:'nominal'|'absolute',enumValues?:string[],modulatable?:boolean}} spec
 */
export function defineParameter(spec) {
  const {path, label, unit} = spec;
  if (typeof path !== 'string' || !PATH.test(path)) throw new TypeError('Invalid parameter path: ' + path);
  if (typeof label !== 'string' || !label) throw new TypeError(path + ': label required.');
  if (!PARAMETER_UNITS.includes(unit)) throw new TypeError(path + ': unknown unit ' + unit);
  const out = {path, label, unit, rate: spec.rate ?? 'init', modulatable: spec.modulatable ?? false};
  if (unit === 'enum') {
    if (!Array.isArray(spec.enumValues) || !spec.enumValues.length) throw new TypeError(path + ': enumValues required.');
    out.enumValues = freeze([...spec.enumValues]);
    out.interpolation = 'step';
  } else if (unit === 'harmonics') {
    out.interpolation = 'step';
  } else if (unit === 'data') {
    // Structured values (partial lists, sample zones, operator tables). `validate` returns a frozen
    // canonical value or throws; values are compared structurally (D-025).
    if (typeof spec.validate !== 'function') throw new TypeError(path + ': data parameters need validate().');
    out.validate = spec.validate;
    out.interpolation = 'step';
  } else {
    const [min, max] = spec.range ?? [];
    if (!Number.isFinite(min) || !Number.isFinite(max) || !(min <= max)) throw new RangeError(path + ': invalid range.');
    out.range = freeze([min, max]);
    out.scale = spec.scale ?? 'linear';
    out.interpolation = spec.interpolation ?? (out.scale === 'log' ? 'log' : 'linear');
    if ((out.scale === 'log' || out.interpolation === 'log') && !(min > 0)) throw new RangeError(path + ': log scale needs a positive range.');
    if (unit === 'hz' || unit === 'ratio') out.frequencyReference = spec.frequencyReference ?? (unit === 'ratio' ? 'nominal' : 'absolute');
  }
  out.default = checkValue(out, spec.default);
  return freeze(out);
}

/** Validate one value against its specification; returns a frozen canonical value. */
export function checkValue(spec, value) {
  const where = spec.path + ': ';
  switch (spec.unit) {
    case 'enum':
      if (!spec.enumValues.includes(value)) throw new RangeError(where + 'expected one of ' + spec.enumValues.join(', ') + '.');
      return value;
    case 'data': {
      const canonical = spec.validate(value, spec.path);
      if (!deepFrozen(canonical)) throw new TypeError(where + 'validate() must return a deeply frozen value.');
      return canonical;
    }
    case 'harmonics': {
      if (!Array.isArray(value) || value.length < 1 || value.length > MAX_HARMONICS)
        throw new RangeError(where + 'harmonics must be an array of 1–' + MAX_HARMONICS + ' amplitudes.');
      if (!value.every(a => Number.isFinite(a) && a >= 0 && a <= 1)) throw new RangeError(where + 'harmonic amplitudes must lie in [0, 1].');
      if (!value.some(a => a > 0)) throw new RangeError(where + 'at least one harmonic must be nonzero.');
      return freeze([...value]);
    }
    default: {
      const [min, max] = spec.range;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
        throw new RangeError(where + 'expected a number within [' + min + ', ' + max + '].');
      return value;
    }
  }
}

function deepFrozen(v) {
  if (!v || typeof v !== 'object') return true;
  return Object.isFrozen(v) && Object.values(v).every(deepFrozen);
}

export function valuesEqual(a, b) {
  if (Array.isArray(a) || Array.isArray(b))
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => valuesEqual(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every(k => Object.hasOwn(b, k) && valuesEqual(a[k], b[k]));
  }
  return a === b;
}
