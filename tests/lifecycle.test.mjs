import test from 'node:test';
import assert from 'node:assert/strict';
import {createXenAudioEngine} from '../src/engine.mjs';
function fixture({state='running',maxVoices=3,resumeTimeoutMs=5000}={}){
  let resume,closeCount=0,requests=0,fail=false;
  const listeners=new Set(),nodes=[],oscillators=[],errors=[];
  const param=()=>({value:0,setValueAtTime(){},linearRampToValueAtTime(){},
    exponentialRampToValueAtTime(){},setValueCurveAtTime(){},cancelScheduledValues(){},setTargetAtTime(){}});
  const node=()=>{const n={disconnected:false,connect(){},disconnect(){this.disconnected=true;}};nodes.push(n);return n;};
  const ctx={state,currentTime:10,sampleRate:48000,destination:{},
    addEventListener(n,f){listeners.add(f);},removeEventListener(n,f){listeners.delete(f);},
    resume(){requests++;return new Promise(r=>{resume=r;});},
    close(){closeCount++;this.state='closed';return Promise.resolve();},
    createGain(){return {...node(),gain:param()};},
    createWaveShaper(){return node();},
    createOscillator(){const o={...node(),frequency:param(),start(){if(fail)throw Error('graph failed');},
      stop(){},end(){this.onended?.();}};oscillators.push(o);return o;}
  };
  const audio=createXenAudioEngine({createContext:()=>ctx,maxVoices,resumeTimeoutMs,onError:e=>errors.push(e)});
  return {audio,ctx,oscillators,errors,listeners,requests:()=>requests,closes:()=>closeCount,
    transition(s){ctx.state=s;for(const fn of listeners)fn();},
    resume(){this.transition('running');resume();},fail(){fail=true;}};
}
const event=(id='a',extra={})=>({voiceId:id,onsetAudioSeconds:11,releaseAudioSeconds:12,frequencyHz:220,...extra});
const group={groupId:'transport'};
test('capacity preflight rejects entire oversized batch; ended voices free capacity',async()=>{
  const f=fixture({maxVoices:2});await f.audio.prepare();
  assert.throws(()=>f.audio.scheduleFrequencyVoices([event('a'),event('b'),event('c')],group),/capacity/);
  assert.equal(f.oscillators.length,0);
  f.audio.scheduleFrequencyVoices([event('a'),event('b')],group);
  assert.equal(f.audio.getStatus().activeVoices,2);
  f.oscillators[0].end();assert.equal(f.audio.getStatus().activeVoices,1);
  f.audio.scheduleFrequencyVoices([event('c')],group);
  assert.equal(f.audio.getStatus().activeVoices,2);
});
test('interruption invalidates pending voices, removes graphs and blocks stale scheduling',async()=>{
  const f=fixture();await f.audio.prepare();
  const h=f.audio.startVoiceHz(220);
  f.audio.scheduleFrequencyVoices([event()],group);
  const old=f.audio.groupRevision('transport'),clock=f.audio.getStatus().clockRevision;
  f.transition('interrupted');
  assert.equal(f.audio.getStatus().activeVoices,0);
  assert.ok(f.oscillators.every(o=>o.disconnected));
  assert.ok(f.audio.getStatus().clockRevision>clock);
  f.transition('running');h.retuneHz(330);h.release();
  assert.deepEqual(f.audio.scheduleFrequencyVoices([event()],{...group,revision:old}),[]);
  assert.equal(f.oscillators.length,2);
});
test('one shared resume and permanent idempotent disposal invalidate late starts',async()=>{
  const f=fixture({state:'suspended'});
  f.audio.startVoiceHz(220);f.audio.startVoiceHz(330);
  assert.equal(f.requests(),1);
  const pending=f.audio.prepare();
  const d=f.audio.dispose();assert.equal(d,f.audio.dispose());
  await d;assert.equal(f.closes(),1);assert.equal(f.listeners.size,0);
  f.resume();await assert.rejects(pending,/changed/);
  await new Promise(r=>setImmediate(r));
  assert.equal(f.oscillators.length,0);
  assert.equal(f.audio.getStatus().state,'disposed');
  assert.throws(()=>f.audio.startVoiceHz(440),/disposed/);
  await assert.rejects(f.audio.prepare(),/disposed/);
});
test('failed node creation is rolled back and does not consume capacity',async()=>{
  const f=fixture();await f.audio.prepare();f.fail();
  assert.throws(()=>f.audio.scheduleFrequencyVoices([event()],group),/graph failed/);
  assert.equal(f.audio.getStatus().activeVoices,0);
  assert.ok(f.oscillators[0].disconnected);
});

test('explicit Play retries a pending resume rather than waiting indefinitely on audition',async()=>{
  const f=fixture({state:'suspended'});
  const held=f.audio.startVoiceHz(220);
  assert.equal(f.requests(),1);
  held.release();
  const playback=f.audio.prepare({retryResume:true});
  assert.equal(f.requests(),2);
  f.resume();await playback;
  await new Promise(r=>setImmediate(r));
  assert.equal(f.audio.getStatus().state,'running');
  assert.equal(f.audio.getStatus().activeVoices,0);
  await f.audio.dispose();
});

test('blocked resume times out, does not start stale audition, and allows explicit retry',async()=>{
  const f=fixture({state:'suspended',resumeTimeoutMs:25});
  const held=f.audio.startVoiceHz(220);
  held.release();
  await assert.rejects(f.audio.prepare(),/initialization timed out/);
  assert.equal(f.audio.getStatus().activeVoices,0);
  const retry=f.audio.prepare({retryResume:true});
  f.resume();await retry;
  assert.equal(f.audio.getStatus().state,'running');
  assert.equal(f.oscillators.length,0);
  await f.audio.dispose();
});
