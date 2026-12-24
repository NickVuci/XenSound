import assert from 'node:assert/strict';
import {createXenAudioEngine} from '../src/engine.mjs';

function fixture(suspended = false) {
  const oscillators = [], errors = [], waiters = [];
  const param = () => {
    const p = {value: 0, events: []};
    for (const n of ['setValueAtTime','linearRampToValueAtTime','exponentialRampToValueAtTime',
      'setValueCurveAtTime','cancelScheduledValues','setTargetAtTime'])
      p[n] = (...args) => p.events.push([n, ...args]);
    return p;
  };
  const context = {
    state: suspended ? 'suspended' : 'running', sampleRate: 48000, currentTime: 10,
    destination: {},
    resume: () => suspended ? new Promise(resolve => waiters.push(resolve)) : Promise.resolve(),
    createOscillator() {
      const o = {frequency: param(), starts: [], stops: [], connect(n) {this.envelope = n;},
        disconnect() {this.disconnected = true;}, start(t) {this.starts.push(t);},
        stop(t) {this.stops.push(t);}};
      oscillators.push(o); return o;
    },
    createGain() {return {gain:param(), connect(n) {this.target = n;}, disconnect() {}};},
    createWaveShaper() {return {connect() {}};}
  };
  const engine = createXenAudioEngine({createContext:()=>context,onError:e=>errors.push(e)});
  return {engine,context,oscillators,errors,resume() {
    context.state='running'; waiters.splice(0).forEach(r=>r());
  }};
}
const tick=()=>new Promise(r=>setImmediate(r));
const event=(extra={})=>({voiceId:'a',onsetAudioSeconds:11,releaseAudioSeconds:13,frequencyHz:317.25,...extra});
const group={groupId:'transport'};
{
  const f=fixture(), e=f.engine;
  assert.equal(e.currentTime(),null);
  assert.throws(()=>e.scheduleFrequencyVoices([event()],group),/prepare/);
  await e.prepare();
  assert.equal(e.currentTime(),10);
  const tokens=e.scheduleFrequencyVoices([event(),event({voiceId:'b',frequencyHz:440.17})],group);
  assert.equal(tokens.length,2);
  assert.deepEqual(f.oscillators.map(o=>o.frequency.value),[317.25,440.17]);
  assert.deepEqual(f.oscillators[0].starts,[11]);
  assert.equal(f.oscillators[0].type,'sine');
  assert.deepEqual(f.oscillators[0].frequency.events,[['setValueAtTime',317.25,11]]);
  assert.equal(f.oscillators[0].envelope.gain.events.length,2,'direct notes sustain until release');
  tokens[0].cancel(); tokens[0].cancel();
  assert.equal(f.oscillators[0].stops.length,2,'future cancellation is idempotent');
  assert.equal(f.oscillators[1].stops.length,1);
  e.cancelGroup('transport');
  assert.deepEqual(e.scheduleFrequencyVoices([event()],{...group,revision:0}),[]);
  assert.equal(e.groupRevision('transport'),1);
}
{
  const f=fixture(),e=f.engine; await e.prepare();
  const curve=[{offsetSeconds:0,hz:220},{offsetSeconds:1,hz:440},{offsetSeconds:2,hz:330}];
  const v={voiceId:'curve',onsetAudioSeconds:11,releaseAudioSeconds:13,pitchCurve:curve};
  e.scheduleFrequencyVoices([v],group);
  assert.deepEqual(f.oscillators[0].frequency.events,[
    ['setValueAtTime',220,11],['exponentialRampToValueAtTime',440,12],
    ['exponentialRampToValueAtTime',330,13]]);
  f.context.currentTime=11.5;
  e.scheduleFrequencyVoices([v],group);
  assert.ok(Math.abs(f.oscillators[1].frequency.value-220*Math.sqrt(2))<1e-10);
  assert.deepEqual(f.oscillators[1].frequency.events.slice(1),[
    ['exponentialRampToValueAtTime',440,12],['exponentialRampToValueAtTime',330,13]]);
  f.context.currentTime=13;
  assert.deepEqual(e.scheduleFrequencyVoices([v],group),[]);
}
{
  const f=fixture(),e=f.engine; await e.prepare();
  const h=e.startVoiceHz(293.123,{groupId:'draw',gain:0.2});
  h.retuneHz(455.678);
  assert.equal(f.oscillators.length,1);
  assert.deepEqual(f.oscillators[0].frequency.events,[['setTargetAtTime',455.678,10,0.008]]);
  assert.equal(f.oscillators[0].stops.length,0);
  e.cancelGroup('draw');
  assert.equal(f.oscillators[0].stops.length,1);
  h.retuneHz(500);h.release();
  assert.equal(f.oscillators[0].frequency.events.length,1);
  f.oscillators[0].onended(); assert.equal(f.oscillators[0].disconnected,true);
}
for (const mode of ['release','group','revision','stop','retune']) {
  const f=fixture(true),e=f.engine;
  const h=e.startVoiceHz(220,{groupId:'draw'});
  if(mode==='release')h.release();
  if(mode==='group')e.cancelGroup('draw');
  if(mode==='revision')e.cancelRevision('draw',0);
  if(mode==='stop')e.stopAll();
  if(mode==='retune')h.retuneHz(440);
  f.resume(); await tick();
  assert.equal(f.oscillators.length,mode==='retune'?1:0,mode);
  if(mode==='retune')assert.equal(f.oscillators[0].frequency.value,440);
}
{
  const f=fixture(),e=f.engine;await e.prepare();
  for(const hz of [0,-1,NaN,Infinity,14,16001]) {
    assert.throws(()=>e.startVoiceHz(hz),RangeError);
    assert.throws(()=>e.scheduleFrequencyVoices([event({frequencyHz:hz})],group),RangeError);
  }
  for(const extra of [{gain:-1},{gain:NaN},{wave:'custom'},{releaseAudioSeconds:11},
    {onsetAudioSeconds:NaN},{voiceId:''},{pitchCurve:[{offsetSeconds:0,hz:220}]}])
    assert.throws(()=>e.scheduleFrequencyVoices([event(),event(extra)],group));
  for(const pitchCurve of [[],[{offsetSeconds:1,hz:220}],
    [{offsetSeconds:0,hz:220},{offsetSeconds:0,hz:330}],
    [{offsetSeconds:0,hz:220},{offsetSeconds:3,hz:330}]])
    assert.throws(()=>e.scheduleFrequencyVoices([event({frequencyHz:undefined,pitchCurve})],group));
  assert.equal(f.oscillators.length,0,'invalid batch is atomic');
  e.scheduleFrequencyVoices([event({releaseAudioSeconds:11.001})],group);
  assert.equal(f.oscillators[0].envelope.gain.events[1][2],11.001);
  assert.equal(f.errors.length,0);
}
console.log('Hz API: scheduling, sustained envelopes, exponential curves, seek, cancellation, resume races and validation passed.');
