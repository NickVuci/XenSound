// B.05.2 periodic waveform coefficients for Web Audio PeriodicWave. Pure.
// Index 0 (DC) is zero: PeriodicWave ignores it, so pulse waves are DC-free.
// The browser band-limits the table; these are the ideal Fourier series.
export const PULSE_HARMONICS = 256;

/** Pulse of duty `width` in (0, 1): high for phase in [0, width). a_n cos + b_n sin. */
export function pulseCoefficients(width, harmonics = PULSE_HARMONICS) {
  if (!(width > 0 && width < 1)) throw new RangeError('Pulse width must lie in (0, 1).');
  const real = new Float32Array(harmonics + 1), imag = new Float32Array(harmonics + 1);
  for (let n = 1; n <= harmonics; n++) {
    real[n] = Math.sin(2 * Math.PI * n * width) / (Math.PI * n);
    imag[n] = (1 - Math.cos(2 * Math.PI * n * width)) / (Math.PI * n);
  }
  return {real, imag};
}

/** Custom harmonic spectrum: amplitudes[k] is the sine amplitude of harmonic k + 1. */
export function harmonicCoefficients(amplitudes) {
  const real = new Float32Array(amplitudes.length + 1), imag = new Float32Array(amplitudes.length + 1);
  amplitudes.forEach((a, k) => { imag[k + 1] = a; });
  return {real, imag};
}

/** Stable cache key and coefficient factory for an oscillator's waveform parameters. */
export function waveTable(wave, {pulseWidth, harmonics} = {}) {
  if (wave === 'pulse') return {key: 'pulse:' + pulseWidth, make: () => pulseCoefficients(pulseWidth)};
  if (wave === 'custom') return {key: 'custom:' + harmonics.join(','), make: () => harmonicCoefficients(harmonics)};
  return null;   // built-in OscillatorNode type
}
