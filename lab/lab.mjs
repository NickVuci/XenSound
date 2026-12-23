// XenSound Lab (B.05.2): a standalone development page for auditioning instrument presets at
// arbitrary frequencies: the reference sine and the Classic hybrid patches (the B.05.2 presets,
// converted to the hybrid engine, D-049). It uses only the public XenSound entry points.
import {createXenAudioEngine} from '../src/engine.mjs';
import {BUILTIN_PRESETS, DEFAULT_PRESET_ID, instantiate, getDefinition, costPerVoice, tailSecondsFor} from '../src/instruments.mjs';
import {HYBRID_BANK} from '../src/synthesis.mjs';
import {offlineAdapter} from '../src/offline-context.mjs';
import {spectrum, peakHz, SR} from '../tests/pcm-helpers.mjs';

const $ = id => document.getElementById(id);
const GROUP = 'lab';
const store = {
  get(key) { try { return localStorage.getItem('nv:xensound-lab:' + key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem('nv:xensound-lab:' + key, value); } catch { /* storage blocked */ } }
};

// ---- Theme toggle (follows the device until pressed; choice kept under `theme`) ----
const themeButton = $('theme');
const media = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : media.matches;
function showTheme() {
  const dark = isDark(), label = dark ? 'Switch to light theme' : 'Switch to dark theme';
  themeButton.classList.toggle('is-dark', dark);
  themeButton.setAttribute('aria-pressed', String(dark));
  themeButton.setAttribute('aria-label', label);
  themeButton.title = label;
}
themeButton.addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch { /* storage blocked */ }
  showTheme();
});
media.addEventListener?.('change', showTheme);
showTheme();

// ---- Pitch parsing: ratios (7/4, 1.5) or cents (386.31c), never rounded to a scale ----
export function parsePitch(text) {
  const s = text.trim();
  let m = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(s);
  if (m) { const r = Number(m[1]) / Number(m[2]); if (r > 0 && Number.isFinite(r)) return {label: s, ratio: r}; }
  m = /^(-?\d+(?:\.\d+)?)\s*(?:c|¢|cents?)$/i.exec(s);
  if (m) return {label: Number(m[1]).toFixed(2) + '¢', ratio: 2 ** (Number(m[1]) / 1200)};
  m = /^\d+(?:\.\d+)?$/.exec(s);
  if (m && Number(s) > 0) return {label: s, ratio: Number(s)};
  throw new RangeError('Cannot read “' + s + '”: use a ratio such as 5/4 or cents such as 386.31c.');
}
export function parseChord(text) {
  const parts = text.split(/[\s,]+/).filter(Boolean);
  if (!parts.length) throw new RangeError('Enter at least one ratio or cents value.');
  if (parts.length > 24) throw new RangeError('At most 24 pitches in a chord.');
  return parts.map(parsePitch);
}
const cents = ratio => 1200 * Math.log2(ratio);

// ---- State ----
const LAB_PRESETS = [...BUILTIN_PRESETS, ...HYBRID_BANK.filter(e => e.family === 'Classic' && e.preset.values['a.mode'] !== 'sample').map(e => e.preset)];
const presetSelect = $('preset');
for (const category of [...new Set(LAB_PRESETS.map(p => p.category))]) {
  const group = document.createElement('optgroup');
  group.label = category;
  for (const p of LAB_PRESETS.filter(q => q.category === category))
    group.append(new Option(p.name, p.presetId));
  presetSelect.append(group);
}
presetSelect.value = LAB_PRESETS.some(p => p.presetId === store.get('preset')) ? store.get('preset') : DEFAULT_PRESET_ID;
for (const id of ['ref', 'chord', 'glide-from', 'glide-to', 'duration', 'dynamic']) {
  const saved = store.get(id);
  if (saved !== null) $(id).value = saved;
}

let engine = null, instrument = null, soundingUntil = 0;

function currentInstrument() {
  const preset = LAB_PRESETS.find(p => p.presetId === presetSelect.value);
  if (!instrument || instrument.presetOrigin.presetId !== preset.presetId) instrument = instantiate(preset, {instanceId: 'lab'});
  return {preset, instrument};
}
function numberField(id, lo, hi, name) {
  const el = $(id), v = Number(el.value);
  const ok = el.value.trim() !== '' && Number.isFinite(v) && v >= lo && v <= hi;
  el.setAttribute('aria-invalid', String(!ok));
  if (!ok) throw new RangeError(name + ' must be between ' + lo + ' and ' + hi + '.');
  return v;
}
const reference = () => numberField('ref', 15, 16000, 'The reference');
const duration = () => numberField('duration', 0.1, 20, 'The duration');
const dynamic = () => Number($('dynamic').value);

function setStatus(text, kind = 'info') { const s = $('status'); s.textContent = text; s.dataset.kind = kind; }
function fail(error) { setStatus('Error: ' + (error?.message ?? String(error)), 'error'); }

function showInstrument() {
  const {preset, instrument: inst} = currentInstrument();
  const definition = getDefinition(inst.definition.id, inst.definition.version);
  $('info').textContent = definition.definitionId + '@' + definition.version + ' · ' + costPerVoice(definition, inst.values).toFixed(1) +
    ' OVE per voice · release tail ' + tailSecondsFor(definition, inst.values).toFixed(2) + ' s';
  $('description').textContent = preset.description || ' ';
}
function showPitches() {
  const list = $('pitch-list');
  list.replaceChildren();
  let chord, ref;
  try { ref = reference(); chord = parseChord($('chord').value); $('chord').setAttribute('aria-invalid', 'false'); }
  catch (e) { if (e.message.startsWith('Cannot read') || e.message.includes('pitch')) $('chord').setAttribute('aria-invalid', 'true'); return; }
  for (const p of chord) {
    const li = document.createElement('li');
    for (const [cls, text] of [['r', p.label], ['c', cents(p.ratio).toFixed(2) + '¢'], ['h', (ref * p.ratio).toFixed(3) + ' Hz']]) {
      const span = document.createElement('span'); span.className = cls; span.textContent = text; li.append(span);
    }
    list.append(li);
  }
}

// ---- Audio ----
async function ready() {
  if (!engine) engine = createXenAudioEngine({onError: fail});
  await engine.prepare();
  await engine.prepareInstruments([currentInstrument().instrument]);
  return engine;
}
function events(kind) {
  const ref = reference(), d = duration(), {instrument: inst} = currentInstrument(), dyn = dynamic();
  const t = engine.currentTime() + 0.05;
  const voice = (voiceId, extra) => ({voiceId, onsetAudioSeconds: t, releaseAudioSeconds: t + d, instrument: inst, dynamic: dyn, ...extra});
  if (kind === 'tone') return [voice('tone', {frequencyHz: ref})];
  if (kind === 'glide') {
    const a = ref * parsePitch($('glide-from').value).ratio, b = ref * parsePitch($('glide-to').value).ratio;
    return [voice('glide', {pitchCurve: [{offsetSeconds: 0, hz: a}, {offsetSeconds: d * 0.2, hz: a}, {offsetSeconds: d * 0.8, hz: b}]})];
  }
  return parseChord($('chord').value).map((p, i) => voice('c' + i, {frequencyHz: ref * p.ratio}));
}
async function play(kind) {
  if (performance.now() < soundingUntil) { stop(); return; }
  try {
    // Check the inputs before waiting for audio, so a typo is reported at once.
    reference(); duration();
    if (kind === 'chord') parseChord($('chord').value);
    await ready();
    engine.cancelGroup(GROUP);
    const list = events(kind);
    engine.scheduleInstrumentVoices(list, {groupId: GROUP});
    const tail = engine.getInstrumentInfo(currentInstrument().instrument).tailSeconds;
    soundingUntil = performance.now() + (duration() + tail + 0.1) * 1000;
    setStatus(kind === 'tone' ? 'Sounding the reference.' : kind === 'glide' ? 'Gliding.' : 'Sounding ' + list.length + ' voices.');
    $('play').textContent = 'Stop';
  } catch (e) { fail(e); }
}
function stop() {
  engine?.cancelGroup(GROUP);
  soundingUntil = 0;
  $('play').textContent = 'Play chord';
  setStatus('Stopped.');
}

/** Render the chord offline (48 kHz, real nodes) and report its level and lowest partial. */
export async function measure() {
  const ref = reference(), d = duration(), chord = parseChord($('chord').value), {instrument: inst} = currentInstrument();
  const tail = tailSecondsFor(getDefinition(inst.definition.id, inst.definition.version), inst.values);
  const ctx = new OfflineAudioContext(1, Math.ceil(SR * (d + tail + 0.2)), SR);
  const offline = createXenAudioEngine({createContext: () => offlineAdapter(ctx), onError: fail, maxVoices: 64, outputLimiter: false});
  await offline.prepare();
  await offline.prepareInstruments([inst]);
  offline.scheduleInstrumentVoices(chord.map((p, i) => ({voiceId: 'm' + i, onsetAudioSeconds: 0.01, releaseAudioSeconds: 0.01 + d,
    instrument: inst, dynamic: dynamic(), frequencyHz: ref * p.ratio})), {groupId: 'measure'});
  const t0 = performance.now();
  const pcm = (await ctx.startRendering()).getChannelData(0);
  const renderMs = performance.now() - t0;
  let peak = 0;
  for (const x of pcm) peak = Math.max(peak, Math.abs(x));
  const a = Math.floor(SR * Math.min(0.01 + d * 0.5, 0.01 + d - 0.05)), b = Math.floor(SR * (0.01 + d));
  let sum = 0;
  for (let i = a; i < b; i++) sum += pcm[i] * pcm[i];
  const rms = Math.sqrt(sum / Math.max(1, b - a));
  const lowest = ref * Math.min(...chord.map(p => p.ratio));
  let f0 = null;
  const n = 1 << 15;
  if (pcm.length >= a + n && rms > 0) f0 = peakHz(spectrum(pcm, a, n), n, lowest * 0.94, lowest * 1.06);
  return {peak, rms, lowestHz: lowest, measuredHz: f0, renderMs, seconds: pcm.length / SR};
}
const dB = x => x > 0 ? (20 * Math.log10(x)).toFixed(2) + ' dBFS' : '−∞ dBFS';

$('tone').addEventListener('click', () => play('tone'));
$('play').addEventListener('click', () => play('chord'));
$('glide').addEventListener('click', () => play('glide'));
$('measure').addEventListener('click', async () => {
  const button = $('measure');
  button.disabled = true;
  setStatus('Measuring.');
  try {
    const m = await measure();
    $('m-peak').textContent = m.peak.toFixed(4) + ' · ' + dB(m.peak);
    $('m-rms').textContent = dB(m.rms);
    $('m-f0').textContent = m.measuredHz === null ? 'n/a (tone too short)' :
      m.measuredHz.toFixed(3) + ' Hz (' + (1200 * Math.log2(m.measuredHz / m.lowestHz)).toFixed(3) + '¢)';
    $('m-time').textContent = m.renderMs.toFixed(0) + ' ms for ' + m.seconds.toFixed(2) + ' s';
    setStatus('Measured.');
  } catch (e) { fail(e); } finally { button.disabled = false; }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') stop(); });

for (const id of ['ref', 'chord', 'glide-from', 'glide-to', 'duration', 'dynamic', 'preset']) {
  $(id).addEventListener('input', () => {
    store.set(id, $(id).value);
    if (id === 'dynamic') $('dynamic-out').textContent = dynamic().toFixed(2);
    if (id === 'preset') showInstrument();
    showPitches();
  });
}
presetSelect.addEventListener('change', () => { store.set('preset', presetSelect.value); showInstrument(); });

setInterval(() => {
  if (soundingUntil && performance.now() >= soundingUntil) { soundingUntil = 0; $('play').textContent = 'Play chord'; setStatus('Ready.'); }
  if (!engine) return;
  const s = engine.getStatus();
  $('engine-state').textContent = s.state;
  $('voices').textContent = String(s.activeVoices);
  $('budget').textContent = s.budgetUsed.toFixed(1) + ' / ' + s.budget + ' OVE';
}, 200);

$('dynamic-out').textContent = dynamic().toFixed(2);
showInstrument();
showPitches();
globalThis.xensoundLab = {get engine() { return engine; }, get instrument() { return currentInstrument().instrument; }, measure, parsePitch, parseChord};
