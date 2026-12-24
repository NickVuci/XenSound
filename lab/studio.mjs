// XenSound Spectral Studio (B.05.3–B.05.7): a standalone development page for the synthesis layer —
// spectral construction (S1–S5, S7, user edits), waveform and measured-vs-theoretical spectra,
// dissonance curves against tuning targets, FM/PM operators, the generated sample, modulation and
// the mixer. Additive, FM/PM and sample instruments are built in their own definitions and play on
// the hybrid engine (D-049). Nothing here touches the workstation.
import {createXenAudioEngine} from '../src/engine.mjs';
import * as S from '../src/instruments/index.mjs';
import * as X from '../src/synthesis/index.mjs';
import {offlineAdapter} from '../src/offline-context.mjs';
import {LEGACY_PRESETS} from '../src/synthesis/legacy-presets.mjs';
const STUDIO_PRESETS = LEGACY_PRESETS.filter(p => p.definition.id !== 'xs.subtractive');
const studioPreset = id => STUDIO_PRESETS.find(p => p.presetId === id) ?? (() => { throw new RangeError('Unknown preset ' + id + '.'); })();
import {spectrum as powerSpectrum, peakHz, bandPower, SR} from '../tests/pcm-helpers.mjs';

const $ = id => document.getElementById(id);
const GROUP = 'studio';
const cents = r => 1200 * Math.log2(r);
const store = {
  get(key) { try { return localStorage.getItem('nv:xensound-studio:' + key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem('nv:xensound-studio:' + key, value); } catch { /* storage blocked */ } }
};

// ---- Theme (as the lab) ----
const themeButton = $('theme'), media = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : media.matches;
function showTheme() {
  const dark = isDark(), label = dark ? 'Switch to light theme' : 'Switch to dark theme';
  themeButton.classList.toggle('is-dark', dark);
  themeButton.setAttribute('aria-pressed', String(dark));
  themeButton.setAttribute('aria-label', label);
  themeButton.title = label;
  redraw();
}
themeButton.addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch { /* storage blocked */ }
  showTheme();
});
media.addEventListener?.('change', showTheme);

// ---- Parsing ----
export function parsePitch(text) {
  const s = text.trim();
  let m = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(s);
  if (m) { const r = Number(m[1]) / Number(m[2]); if (r > 0 && Number.isFinite(r)) return r; }
  m = /^(-?\d+(?:\.\d+)?)\s*(?:c|¢|cents?)$/i.exec(s);
  if (m) return 2 ** (Number(m[1]) / 1200);
  throw new RangeError('Cannot read “' + s + '”: use a ratio such as 5/4 or cents such as 360c.');
}
/** "10edo", "13edt", "7ed3/2", or a list of ratios "9/8 5/4 3/2" (period 2/1). */
export function parseTuning(text) {
  const s = text.trim().toLowerCase();
  const m = /^(\d+)\s*ed(o|t|\d+(?:\/\d+)?)$/.exec(s);
  if (m) {
    const period = m[2] === 'o' ? '2/1' : m[2] === 't' ? '3/1' : m[2].includes('/') ? m[2] : m[2] + '/1';
    return {kind: 'ed', divisions: Number(m[1]), period};
  }
  const parts = s.split(/[\s,]+/).filter(Boolean);
  if (parts.length && parts.every(p => /^\d+\/\d+$/.test(p))) return {kind: 'ratios', ratios: parts, period: '2/1'};
  throw new RangeError('Cannot read the tuning “' + text.trim() + '”: write 10edo, 13edt, 7ed3/2 or ratios such as 9/8 5/4 3/2.');
}
const periodCents = t => { const [n, d = 1] = t.period.split('/').map(Number); return cents(n / d); };
/** Tuning pitches between 0 and `max` cents (targets for the dissonance curve). */
export function tuningTargets(t, max = 1250) {
  const P = periodCents(t);
  const degrees = t.kind === 'ed' ? Array.from({length: t.divisions}, (_, k) => k * P / t.divisions)
    : [0, ...t.ratios.map(r => { const [n, d] = r.split('/').map(Number); return ((cents(n / d) % P) + P) % P; })];
  const out = new Set();
  for (let k = 0; k * P <= max; k++) for (const d of degrees) if (d + k * P <= max + 1e-9) out.add(+(d + k * P).toFixed(9));
  const label = c => t.kind === 'ed' ? Math.round(c / (P / t.divisions)) + '\\' + t.divisions + (t.period === '2/1' ? '' : ' (' + t.period + ')') : c.toFixed(2) + '¢';
  return [...out].sort((a, b) => a - b).map(c => ({cents: c, label: label(c)}));
}

const TEMPERAMENTS = {
  meantone: {primes: [2, 3, 5], mapping: [[1, 1, 0], [0, 1, 4]], generators: [X.generatorKey.ratio(2), X.generatorKey.root(5, 1, 1, 4)], label: '¼-comma meantone'},
  magic: {primes: [2, 3, 5], mapping: [[1, 0, 2], [0, 5, 1]], generators: [X.generatorKey.ratio(2), X.generatorKey.root(3, 1, 1, 5)], label: 'magic, pure 3/1'},
  porcupine: {primes: [2, 3, 5], mapping: [[1, 2, 3], [0, -3, -5]], generators: [X.generatorKey.ratio(2), X.generatorKey.root(4, 3, 1, 3)], label: 'porcupine, pure 4/3'}
};
const smooth5 = count => { const out = []; for (let n = 1; out.length < count; n++) { let m = n; for (const p of [2, 3, 5]) while (m % p === 0) m /= p; if (m === 1) out.push(n); } return out; };

// ---- Controls ----
const SOURCES = [['harmonic', 'S1 · Harmonic series'], ['odd', 'S2 · Odd harmonics'], ['stretched', 'S3 · Stretched (pseudo-octave)'],
  ['mapped', 'S4 · Harmonics mapped to a tuning'], ['tempered', 'S5 · Tempered harmonics'], ['bar', 'S7 · Free bar (modal)'], ['stiff', 'S7 · Stiff string']];
for (const [v, label] of SOURCES) $('source').append(new Option(label, v));
const presetGroup = document.createElement('optgroup');
presetGroup.label = 'Presets';
for (const p of STUDIO_PRESETS) presetGroup.append(new Option(p.name, 'preset:' + p.presetId));
$('source').append(presetGroup);
for (const a of Object.keys(X.ALGORITHMS)) $('algorithm').append(new Option(a, a));
// Short option text (model and weighting); the full model label is in the caption under the curve (D-014).
// Long option text widened the page in WebKit, which lays a select out at its longest option.
const SHORT_MODEL = {'sethares1993-product': 'Sethares 1993 · product a1·a2', 'sethares-min': 'Sethares · min(a1, a2)'};
for (const [id, m] of Object.entries(X.DISSONANCE_MODELS)) { const o = new Option(SHORT_MODEL[id] ?? m.label, id); o.title = m.label; $('model').append(o); }
const FIELDS = ['engine', 'source', 'count', 'rolloff', 'pseudo', 'tuning', 'temperament', 'inharm', 'algorithm', 'op2-ratio', 'op2-index',
  'tracking', 'feedback', 'model', 'diss-f0', 'targets', 'ref', 'interval', 'compare', 'duration', 'vibrato', 'swell', 'reverb', 'delay'];
for (const id of FIELDS) { const saved = store.get(id); if (saved !== null) $(id).value = saved; }
if (!$('source').value) $('source').value = 'harmonic';
if (!$('algorithm').value) $('algorithm').value = '2>1';

function numberField(id, lo, hi, name) {
  const el = $(id), v = Number(el.value);
  const ok = el.value.trim() !== '' && Number.isFinite(v) && v >= lo && v <= hi;
  el.setAttribute('aria-invalid', String(!ok));
  if (!ok) throw new RangeError(name + ' must be between ' + lo + ' and ' + hi + '.');
  return v;
}
function setStatus(text, kind = 'info') { const s = $('status'); s.textContent = text; s.dataset.kind = kind; }
function fail(error) { setStatus('Error: ' + (error?.message ?? String(error)), 'error'); }

// ---- The current spectrum (additive) and instrument ----
let spectrum = null, derivedFrom = null, edited = false;
function amplitudeOptions(count) {
  const r = $('rolloff').value;
  return r === 'inverse' ? {rolloff: 1} : r === 'flat' ? {rolloff: 0} : {amplitudes: Array.from({length: count}, (_, i) => 0.88 ** i)};
}
/** Build the spectrum named by the source controls (pure; throws on invalid input). */
export function buildSpectrum() {
  const source = $('source').value;
  if (source.startsWith('preset:')) {
    const p = studioPreset(source.slice(7));
    return {spectrum: p.values.spectrum ?? null, preset: p, from: null};
  }
  const count = numberField('count', 1, 64, 'The number of partials'), opts = amplitudeOptions(count);
  switch (source) {
    case 'harmonic': return {spectrum: X.harmonicSpectrum(count, opts), from: null};
    case 'odd': return {spectrum: X.selectedHarmonicSpectrum({select: 'odd', count}, opts), from: null};
    case 'stretched': return {spectrum: X.stretchedSpectrum(count, {pseudoOctave: numberField('pseudo', 1.5, 3, 'The pseudo-octave')}, opts), from: null};
    case 'mapped': { const t = parseTuning($('tuning').value); return {spectrum: X.mappedSpectrum(t, count, opts), from: t}; }
    case 'tempered': {
      const t = TEMPERAMENTS[$('temperament').value], harmonics = smooth5(count);
      return {spectrum: X.temperedSpectrum(t, harmonics[harmonics.length - 1], {...opts, harmonics}), from: t};
    }
    case 'bar': return {spectrum: X.freeBarSpectrum(Math.min(count, 32), opts), from: null};
    case 'stiff': return {spectrum: X.stiffStringSpectrum(count, numberField('inharm', 0, 0.05, 'B'), opts), from: null};
  }
  throw new RangeError('Unknown source.');
}
function refreshSpectrum() {
  const {spectrum: s, from} = buildSpectrum();
  spectrum = s; derivedFrom = from; edited = false;
}

const engineKind = () => $('engine').value;
export function currentInstrument(spec = spectrum) {
  const kind = engineKind(), source = $('source').value;
  const preset = source.startsWith('preset:') ? studioPreset(source.slice(7)) : null;
  if (preset && preset.definition.id === 'xs.' + kind && !(kind === 'additive' && (edited || spec !== spectrum))) {
    return S.instantiate({definition: preset.definition, values: preset.values}, {instanceId: 'studio'});
  }
  if (kind === 'additive') {
    if (!spec) throw new RangeError('This preset is not an additive spectrum: choose an engine that matches it.');
    // Level by formula (RMS of the partial sum vs a unit sine, peak-capped); presets carry measured levels.
    const a = spec.partials.map(p => p.amplitude), rms = Math.sqrt(a.reduce((s, x) => s + x * x, 0)), sum = a.reduce((s, x) => s + x, 0);
    return S.instantiate({definition: {id: 'xs.additive', version: 1}, values: {spectrum: spec,
      'amp.attack': 0.01, 'amp.release': 0.25, 'output.level': Math.min(1 / rms, 2 / sum, 8)}}, {instanceId: 'studio'});
  }
  if (kind === 'sample') return S.instantiate({definition: {id: 'xs.sample', version: 1}, values: {'output.level': 4.42}}, {instanceId: 'studio'});
  const values = {algorithm: $('algorithm').value, 'op2.ratio': numberField('op2-ratio', 1 / 64, 64, 'The modulator ratio'),
    'op2.index': numberField('op2-index', 0, 32, 'The index'), 'amp.attack': 0.005, 'amp.sustain': 0.8, 'amp.release': 0.3, 'output.level': 1.2};
  for (const n of [3, 4]) { values['op' + n + '.ratio'] = n - 1; values['op' + n + '.index'] = 1; }
  if (kind === 'fm') values['index.tracking'] = $('tracking').value;
  else values['op2.feedback'] = numberField('feedback', 0, 1.5, 'Feedback');
  return S.instantiate({definition: {id: kind === 'fm' ? 'xs.fm' : 'xs.pm', version: 1}, values}, {instanceId: 'studio'});
}

// ---- Partial table ----
function showPartials() {
  const body = $('partials').tBodies[0];
  body.replaceChildren();
  if (!spectrum) return;
  spectrum.partials.forEach((p, i) => {
    const tr = document.createElement('tr');
    const cell = (content) => { const td = document.createElement('td'); td.append(content); tr.append(td); return td; };
    cell(String(i + 1));
    const input = (field, value, step) => {
      const el = document.createElement('input');
      el.type = 'number'; el.step = step; el.value = String(+value.toFixed(6)); el.className = 'num'; el.dataset.index = String(i); el.dataset.field = field;
      el.setAttribute('aria-label', field + ' of partial ' + (i + 1));
      return el;
    };
    cell(input('ratio', p.ratio, 'any'));
    cell(cents(p.ratio).toFixed(2));
    cell(input('amplitude', p.amplitude, '0.01'));
    cell(input('phase', p.phase / Math.PI, '0.05'));
    cell(p.provenance.kind === 'exact' ? X.describeKey(p.provenance.key) : p.provenance.kind);
    body.append(tr);
  });
}
$('partials').addEventListener('change', e => {
  const el = e.target;
  if (!el.dataset?.field) return;
  try {
    const i = Number(el.dataset.index), v = Number(el.value);
    const partials = spectrum.partials.map(p => ({ratio: p.ratio, amplitude: p.amplitude, phase: p.phase, decay: p.decay, provenance: p.provenance}));
    const q = partials[i];
    if (el.dataset.field === 'ratio') { q.ratio = v; q.provenance = {kind: 'user'}; }
    else if (el.dataset.field === 'amplitude') q.amplitude = v;
    else q.phase = v * Math.PI;
    spectrum = X.validateSpectrum({partials, derivation: spectrum.derivation});
    edited = true;
    el.setAttribute('aria-invalid', 'false');
    afterChange();
  } catch (error) { el.setAttribute('aria-invalid', 'true'); fail(error); }
});
$('add-partial').addEventListener('click', () => {
  try {
    const last = spectrum.partials[spectrum.partials.length - 1];
    spectrum = X.validateSpectrum({partials: [...spectrum.partials, {ratio: last.ratio + 1, amplitude: last.amplitude / 2}], derivation: spectrum.derivation});
    edited = true; afterChange();
  } catch (e) { fail(e); }
});
$('normalise').addEventListener('click', () => { try { spectrum = X.normalize(spectrum, 'peak'); edited = true; afterChange(); } catch (e) { fail(e); } });

// ---- Info and derivation (D-010: frozen unless re-derived explicitly) ----
function showInfo() {
  for (const el of document.querySelectorAll('[data-for]')) {
    const f = el.dataset.for, kind = engineKind(), source = $('source').value;
    const show = f === 'additive' ? kind === 'additive' : f === 'operators' ? kind === 'fm' || kind === 'pm' : f === 'fm' || f === 'pm' ? kind === f
      : kind === 'additive' && source === f;
    el.hidden = !show;
  }
  try {
    const inst = currentInstrument(), def = S.getDefinition(inst.definition.id, inst.definition.version);
    $('info').textContent = def.definitionId + '@' + def.version + ' · ' + S.costPerVoice(def, inst.values).toFixed(1) + ' OVE per voice · tail ' +
      S.tailSecondsFor(def, inst.values).toFixed(2) + ' s';
  } catch (e) { $('info').textContent = e.message; }
  const d = spectrum?.derivation, rederive = $('rederive');
  rederive.hidden = true;
  if (engineKind() !== 'additive' || !spectrum) { $('derivation').textContent = ' '; return; }
  if (!d) { $('derivation').textContent = edited ? 'User spectrum (edited).' : 'Constructed directly; no tuning dependency.'; return; }
  let text = 'Derived by ' + d.method + ' from ' + (d.source.label ?? JSON.stringify(d.source)) + ' — frozen snapshot.';
  if (d.method === 'S4' && $('source').value === 'mapped') {
    try {
      const now = parseTuning($('tuning').value);
      if (X.isDerivationStale(spectrum, now)) { text += ' The tuning field has changed since; the spectrum has not.'; rederive.hidden = false; }
    } catch { /* invalid tuning text: nothing to compare */ }
  }
  if (edited) text += ' Edited afterwards.';
  $('derivation').textContent = text;
}
$('rederive').addEventListener('click', () => {
  try { spectrum = X.rederive(spectrum, parseTuning($('tuning').value)); edited = false; afterChange(); setStatus('Re-derived from the new tuning.'); }
  catch (e) { fail(e); }
});

// ---- Plots ----
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
function canvas(id) {
  const c = $(id), ratio = devicePixelRatio || 1, w = c.clientWidth || c.width, h = c.height;
  if (c.width !== Math.round(w * ratio)) { c.width = Math.round(w * ratio); c.style.height = h / 1 + 'px'; }
  const g = c.getContext('2d');
  g.setTransform(c.width / w, 0, 0, c.width / w, 0, 0);
  g.clearRect(0, 0, w, c.height);
  g.font = '11px ' + css('--font-mono');
  return {g, w, h: c.height / (c.width / w)};
}
let lastMeasure = null, lastCurve = null;
function drawWave() {
  const {g, w, h} = canvas('wave');
  g.strokeStyle = css('--hairline'); g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
  if (!lastMeasure) return;
  const {pcm, f0} = lastMeasure, start = Math.floor(0.5 * SR), n = Math.min(Math.ceil(3 * SR / f0), Math.floor(0.03 * SR));
  let peak = 1e-9; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(pcm[start + i]));
  g.strokeStyle = css('--blue'); g.lineWidth = 1.5; g.beginPath();
  for (let i = 0; i < n; i++) { const x = i / (n - 1) * w, y = h / 2 - pcm[start + i] / peak * (h / 2 - 6); i ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.stroke();
  g.fillStyle = css('--ink-muted'); g.fillText((n / SR * 1000).toFixed(1) + ' ms', 4, 12);
}
function drawSpectrum() {
  const {g, w, h} = canvas('spec');
  if (!lastMeasure) return;
  const {power, n, f0, theory} = lastMeasure, top = Math.max(...theory.map(t => t.hz), f0 * 4) * 1.15, lo = -90;
  const ref = Math.max(...power), x = hz => hz / top * w, y = dB => Math.max(0, Math.min(h, (dB / lo) * (h - 14) + 4));
  g.strokeStyle = css('--hairline');
  for (let d = -20; d > lo; d -= 20) { g.beginPath(); g.moveTo(0, y(d)); g.lineTo(w, y(d)); g.stroke(); g.fillStyle = css('--ink-muted'); g.fillText(d + ' dB', 2, y(d) - 2); }
  g.strokeStyle = css('--ink'); g.lineWidth = 1; g.beginPath();
  const maxBin = Math.min(power.length - 1, Math.floor(top * n / SR));
  for (let k = 1; k <= maxBin; k++) { const v = 10 * Math.log10(power[k] / ref + 1e-30); k > 1 ? g.lineTo(x(k * SR / n), y(v)) : g.moveTo(x(k * SR / n), y(v)); }
  g.stroke();
  const amax = Math.max(...theory.map(t => t.amplitude));
  g.fillStyle = css('--gold');
  for (const t of theory) { g.beginPath(); g.arc(x(t.hz), y(20 * Math.log10(t.amplitude / amax)), 3.5, 0, 2 * Math.PI); g.fill(); }
  g.fillStyle = css('--ink-muted'); g.fillText(Math.round(top) + ' Hz', w - 60, h - 4);
}
function drawCurve() {
  const {g, w, h} = canvas('diss');
  if (!lastCurve) return;
  const {curve, minima, targets} = lastCurve, v = curve.points.map(p => p.value), max = Math.max(...v), min = Math.min(...v);
  const x = c => c / 1250 * (w - 8) + 4, y = d => h - 18 - (d - min) / (max - min || 1) * (h - 30);
  g.strokeStyle = css('--hairline'); g.fillStyle = css('--ink-muted');
  for (const t of targets) { g.beginPath(); g.moveTo(x(t.cents), h - 18); g.lineTo(x(t.cents), h - 10); g.stroke(); }
  for (let c = 0; c <= 1200; c += 200) g.fillText(String(c), x(c) - (c ? 10 : 0), h - 1);
  g.strokeStyle = css('--blue'); g.lineWidth = 1.5; g.beginPath();
  curve.points.forEach((p, i) => i ? g.lineTo(x(p.cents), y(p.value)) : g.moveTo(x(p.cents), y(p.value)));
  g.stroke();
  g.fillStyle = css('--gold');
  for (const m of minima) { g.beginPath(); g.arc(x(m.cents), y(m.value), 3.5, 0, 2 * Math.PI); g.fill(); }
}
function redraw() { if (!$('wave')) return; drawWave(); drawSpectrum(); drawCurve(); }
addEventListener('resize', redraw);

// ---- Dissonance curve ----
/** The spectrum the curve uses: the additive spectrum, or the partials measured from the last render. */
function curveSpectrum() {
  if (engineKind() === 'additive' && spectrum) return spectrum;
  if (lastMeasure?.measuredSpectrum) return lastMeasure.measuredSpectrum;
  return null;
}
export function curve() {
  const spec = curveSpectrum();
  if (!spec) { lastCurve = null; $('diss-note').textContent = 'Measure first: for operator and sample engines the curve uses the measured partials.'; $('minima').tBodies[0].replaceChildren(); drawCurve(); return null; }
  const f0 = numberField('diss-f0', 20, 4000, 'The lower tone'), model = $('model').value;
  const tuning = parseTuning($('targets').value);
  const compare = $('compare').value === 'harmonic' ? X.harmonicSpectrum(spec.partials.length, amplitudeOptions(spec.partials.length)) : null;
  const c = X.dissonanceCurve(spec, spec, {f0, model, stepCents: 2, toCents: 1250});
  const minima = X.localMinima(c, {minDepth: 0.01}), targets = tuningTargets(tuning);
  const rows = minima.map(m => {
    let best = targets[0];
    for (const t of targets) if (Math.abs(t.cents - m.cents) < Math.abs(best.cents - m.cents)) best = t;
    return {...m, target: best, error: m.cents - best.cents};
  });
  lastCurve = {curve: c, minima, targets, rows, compare: compare ? X.localMinima(X.dissonanceCurve(compare, compare, {f0, model, stepCents: 2, toCents: 1250}), {minDepth: 0.01}) : null};
  const body = $('minima').tBodies[0];
  body.replaceChildren();
  for (const r of rows) {
    const tr = document.createElement('tr');
    for (const text of [r.cents.toFixed(2), r.relativeDepth.toFixed(3), r.width.toFixed(1), r.target.label, (r.error >= 0 ? '+' : '') + r.error.toFixed(2)]) {
      const td = document.createElement('td'); td.textContent = text; tr.append(td);
    }
    body.append(tr);
  }
  $('diss-note').textContent = c.label + ' · ' + minima.length + ' minima (relative depth ≥ 0.01) · model prediction, not a listening result' +
    (lastCurve.compare ? ' · harmonic comparison: ' + lastCurve.compare.length + ' minima' : '') + (spec === spectrum ? '' : ' · from measured partials');
  drawCurve();
  return lastCurve;
}

// ---- Measurement ----
const bessel = (k, x) => { let s = 0; for (let m = 0; m < 40; m++) { let t = (x / 2) ** (2 * m + k); for (let j = 1; j <= m; j++) t /= j; for (let j = 1; j <= m + k; j++) t /= j; s += (m % 2 ? -1 : 1) * t; } return s; };
function theoryFor(inst, f0) {
  const v = inst.values;
  if (v.spectrum) return v.spectrum.partials.filter(p => p.amplitude > 0 && f0 * p.ratio < 0.4 * SR).map(p => ({hz: f0 * p.ratio, amplitude: p.amplitude}));
  if (inst.definition.id !== 'xs.sample' && v.algorithm === '2>1' && !(v['op2.feedback'] > 0)) {
    const fm = f0 * v['op2.ratio'], I = v['op2.index'], out = [];
    for (let k = -8; k <= 8; k++) { const hz = f0 + k * fm, a = Math.abs(bessel(Math.abs(k), I)); if (hz > 0 && hz < 0.4 * SR && a > 1e-3) out.push({hz, amplitude: a}); }
    return out;
  }
  return [{hz: f0, amplitude: 1}];
}
export async function measure() {
  const inst = currentInstrument(), f0 = numberField('ref', 15, 8000, 'The reference');
  const ctx = new OfflineAudioContext(1, Math.ceil(SR * 1.6), SR);
  const offline = createXenAudioEngine({createContext: () => offlineAdapter(ctx), onError: fail, maxVoices: 64, budget: 4096, outputLimiter: false});
  await offline.prepare();
  await offline.prepareInstruments([inst]);
  offline.scheduleInstrumentVoices([{voiceId: 'm', frequencyHz: f0, onsetAudioSeconds: 0.01, releaseAudioSeconds: 1.4, instrument: inst, dynamic: 0.14}], {groupId: 'm'});
  const t0 = performance.now();
  const pcm = (await ctx.startRendering()).getChannelData(0);
  const renderMs = performance.now() - t0, n = 32768, start = Math.floor(0.3 * SR), power = powerSpectrum(pcm, start, n);
  let peak = 0; for (const x of pcm) peak = Math.max(peak, Math.abs(x));
  const theory = theoryFor(inst, f0), strongest = theory.reduce((a, b) => b.amplitude > a.amplitude ? b : a);
  let freqError = 0, ampError = 0;
  const exact = true, amplitudes = theory.length > 1;
  for (const t of theory) {
    if (t.amplitude / strongest.amplitude < 0.01) continue;
    const measured = peakHz(power, n, t.hz * 0.995, t.hz * 1.005);
    freqError = Math.max(freqError, Math.abs(cents(measured / t.hz)));
    ampError = Math.max(ampError, Math.abs(10 * Math.log10(bandPower(power, n, t.hz) / bandPower(power, n, strongest.hz)) - 20 * Math.log10(t.amplitude / strongest.amplitude)));
  }
  // Measured partials (for operator/sample curves): the 16 strongest spectral peaks above −60 dB.
  const ref = Math.max(...power), peaks = [];
  for (let k = 2; k < n / 2 - 1; k++) if (power[k] > power[k - 1] && power[k] >= power[k + 1] && power[k] > ref * 1e-6) peaks.push(k);
  peaks.sort((a, b) => power[b] - power[a]);
  const chosen = peaks.slice(0, 16).map(k => peakHz(power, n, (k - 2) * SR / n, (k + 2) * SR / n)).filter(hz => hz / f0 >= 1 / 64 && hz / f0 <= 1024);
  const list = [], seen = [];
  for (const hz of chosen) if (!seen.some(s => Math.abs(cents(s / hz)) < 5)) { seen.push(hz); list.push({ratio: hz / f0, amplitude: Math.sqrt(bandPower(power, n, hz) / bandPower(power, n, chosen[0]))}); }
  let measuredSpectrum = null;
  try { measuredSpectrum = X.measuredSpectrum(list.map(p => ({...p, amplitude: Math.min(1, p.amplitude)})), 'XenSound studio offline render, ' + inst.definition.id + ' at ' + f0 + ' Hz'); } catch { /* too few peaks */ }
  lastMeasure = {pcm, power, n, f0, theory, peak, renderMs, freqError: exact ? freqError : null, ampError: amplitudes ? ampError : null, measuredSpectrum};
  drawWave(); drawSpectrum();
  return {peak, renderMs, freqErrorCents: lastMeasure.freqError, ampErrorDb: lastMeasure.ampError, partials: theory.length};
}
const dB = x => x > 0 ? (20 * Math.log10(x)).toFixed(2) + ' dBFS' : '−∞ dBFS';
$('measure').addEventListener('click', async () => {
  const button = $('measure');
  button.disabled = true;
  setStatus('Measuring.');
  try {
    const m = await measure();
    $('m-freq').textContent = m.freqErrorCents === null ? 'n/a' : m.freqErrorCents.toFixed(4) + '¢ max';
    $('m-amp').textContent = m.ampErrorDb === null ? 'n/a' : m.ampErrorDb.toFixed(3) + ' dB max';
    $('m-peak').textContent = m.peak.toFixed(4) + ' · ' + dB(m.peak);
    $('m-time').textContent = m.renderMs.toFixed(0) + ' ms for 1.6 s';
    curve();
    setStatus('Measured.');
  } catch (e) { fail(e); } finally { button.disabled = false; }
});

// ---- Real-time audition, modulation and mixer ----
let engine = null, mixer = null, mixKey = '', soundingUntil = 0;
function mixDescription() {
  const reverbDb = numberField('reverb', -60, 0, 'The reverb send'), delay = $('delay').value === 'on';
  if (reverbDb <= -60 && !delay) return null;
  return {returns: reverbDb > -60 ? [{returnId: 'verb', effect: {type: 'reverb', seconds: 2.2, seed: 'studio'}}] : [],
    buses: [{busId: 'main', inserts: delay ? [{type: 'delay', time: 0.3, feedback: 0.35, mix: 0.3}] : [], sends: reverbDb > -60 ? [{returnId: 'verb', levelDb: reverbDb}] : []}]};
}
function syncMixer() {
  const d = mixDescription(), key = JSON.stringify(d);
  if (key === mixKey && (mixer || !d)) return;
  mixer?.dispose(); mixer = null; mixKey = key;
  if (d) mixer = X.createMixer(engine, d);
  $('mix-note').textContent = mixer ? 'Mixer: ' + (mixer.report.pitchAltering.length ? 'pitch-altering effects: ' + mixer.report.pitchAltering.join(', ') : 'no pitch-altering effects') +
    ' · tail ' + mixer.tailSeconds().toFixed(1) + ' s · latency ' + (mixer.latencySeconds() * 1000).toFixed(0) + ' ms (nominal)' : 'Direct output (no mixer).';
}
function expression(d) {
  const e = {};
  const depth = numberField('vibrato', 0, 100, 'The vibrato depth');
  if (depth > 0) e.modulators = [{type: 'lfo', target: 'pitch.offset', rateHz: 5.5, depth, delay: 0.25, fadeIn: 0.3}];
  if ($('swell').value === 'on') e.automation = {'amp.level': {knots: [{t: 0, v: -18}, {t: d * 0.6, v: 0}]}};
  return Object.keys(e).length ? e : undefined;
}
async function ready(instruments) {
  if (!engine) engine = createXenAudioEngine({onError: fail});
  await engine.prepare();
  await engine.prepareInstruments(instruments);
  syncMixer();
}
async function play(kind) {
  if (performance.now() < soundingUntil) { stop(); return; }
  try {
    const inst = currentInstrument(), d = numberField('duration', 0.2, 10, 'The duration'), ref = numberField('ref', 15, 8000, 'The reference');
    const ratio = parsePitch($('interval').value);
    const second = kind === 'interval' && $('compare').value === 'harmonic' && engineKind() === 'additive'
      ? currentInstrument(X.harmonicSpectrum(spectrum.partials.length, amplitudeOptions(spectrum.partials.length))) : null;
    await ready(second ? [inst, second] : [inst]);
    engine.cancelGroup(GROUP);
    const t = engine.currentTime() + 0.05, expr = expression(d), busId = mixer ? 'main' : undefined;
    const voice = (voiceId, instrument, at, extra) => ({voiceId, onsetAudioSeconds: at, releaseAudioSeconds: at + d, instrument, dynamic: 0.14,
      ...(expr ? {expression: expr} : {}), ...(busId ? {busId} : {}), ...extra});
    let list;
    if (kind === 'note') list = [voice('n', inst, t, {frequencyHz: ref})];
    else if (kind === 'glide') list = [voice('g', inst, t, {pitchCurve: [{offsetSeconds: 0, hz: ref}, {offsetSeconds: d * 0.2, hz: ref}, {offsetSeconds: d * 0.8, hz: ref * ratio}]})];
    else {
      list = [voice('a', inst, t, {frequencyHz: ref}), voice('b', inst, t, {frequencyHz: ref * ratio})];
      if (second) list.push(voice('c', second, t + d + 0.4, {frequencyHz: ref}), voice('d', second, t + d + 0.4, {frequencyHz: ref * ratio}));
    }
    engine.scheduleInstrumentVoices(list, {groupId: GROUP});
    const tail = engine.getInstrumentInfo(inst).tailSeconds + (mixer ? Math.min(mixer.tailSeconds(), 3) : 0);
    soundingUntil = performance.now() + ((second ? 2 * d + 0.4 : d) + tail + 0.1) * 1000;
    $('play').textContent = 'Stop';
    setStatus(kind === 'note' ? 'Sounding the reference.' : kind === 'glide' ? 'Gliding.' : second ? 'Interval, then the harmonic comparison.' : 'Sounding the interval.');
  } catch (e) { fail(e); }
}
function stop() {
  engine?.stopAll();
  soundingUntil = 0;
  $('play').textContent = 'Play interval';
  setStatus('Stopped.');
}
$('note').addEventListener('click', () => play('note'));
$('play').addEventListener('click', () => play('interval'));
$('glide').addEventListener('click', () => play('glide'));
document.addEventListener('keydown', e => { if (e.key === 'Escape') stop(); });

// ---- Wiring ----
function afterChange() { showPartials(); showInfo(); lastMeasure = null; drawWave(); drawSpectrum(); try { curve(); } catch (e) { fail(e); } }
const SPECTRUM_FIELDS = new Set(['source', 'count', 'rolloff', 'pseudo', 'temperament', 'inharm']);
for (const id of FIELDS) {
  $(id).addEventListener('change', () => {
    store.set(id, $(id).value);
    try {
      if (SPECTRUM_FIELDS.has(id)) {
        const src = $('source').value;
        if (src.startsWith('preset:')) {
          const p = studioPreset(src.slice(7));
          $('engine').value = p.definition.id.slice(3);
        }
        refreshSpectrum();
      }
      if (id === 'tuning' && $('source').value === 'mapped' && !spectrum?.derivation) refreshSpectrum();
      if (['reverb', 'delay'].includes(id) && engine) syncMixer();
      afterChange();
      if (id !== 'tuning') setStatus('Ready.');
      else showInfo();
    } catch (e) { fail(e); }
  });
}
$('tuning').addEventListener('input', showInfo);

setInterval(() => {
  if (soundingUntil && performance.now() >= soundingUntil) { soundingUntil = 0; $('play').textContent = 'Play interval'; setStatus('Ready.'); }
  if (!engine) return;
  const s = engine.getStatus();
  $('engine-state').textContent = s.state;
  $('voices').textContent = String(s.activeVoices);
  $('budget').textContent = s.budgetUsed.toFixed(1) + ' / ' + s.budget + ' OVE';
}, 200);

const assetsReady = X.registerReferenceTone().catch(e => fail(e));
try { refreshSpectrum(); } catch (e) { fail(e); $('source').value = 'harmonic'; refreshSpectrum(); }
showTheme();
afterChange();
setStatus('Press a button below to start audio.');
globalThis.xensoundStudio = {get engine() { return engine; }, get spectrum() { return spectrum; }, get mixer() { return mixer; },
  measure, curve, buildSpectrum, currentInstrument, parseTuning, tuningTargets, parsePitch, assetsReady};
