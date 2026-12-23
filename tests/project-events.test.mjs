// XenCore's audio events played by the real XenSound engine on a mocked audio graph.
import test from 'node:test';
import assert from 'node:assert/strict';
import {hzToPitch} from 'xencore';
import {createXenAudioEngine} from '../src/engine.mjs';
import {createNote,createEvent,createProject,toAudioEvents} from 'xencore/music';
const close=(a,b,tol=1e-9)=>assert.ok(Math.abs(a-b)<tol,`${a} != ${b}`);
const note=(id,start,duration,hz)=>createNote({id,start,duration,pitch:hzToPitch(hz)});
const curve=()=>createEvent({id:'glide',start:0,duration:2,amplitude:.2,pitchCurve:[
  {offsetSeconds:0,pitch:hzToPitch(220)},{offsetSeconds:1,pitch:hzToPitch(440)},
  {offsetSeconds:2,pitch:hzToPitch(880)}]});
test('actual Xen Audio accepts serialized project events, curves, polyphony and cancellation',async()=>{
  const oscillators=[];
  const param=()=>({value:0,events:[],setValueAtTime(...a){this.events.push(['set',...a]);},
    linearRampToValueAtTime(...a){this.events.push(['linear',...a]);},
    exponentialRampToValueAtTime(...a){this.events.push(['exp',...a]);},
    setValueCurveAtTime(){},cancelScheduledValues(){}});
  const ctx={state:'running',sampleRate:48000,currentTime:10,destination:{},
    createGain(){return {gain:param(),connect(){},disconnect(){}};},
    createWaveShaper(){return {connect(){}};},
    createOscillator(){const o={frequency:param(),starts:[],stops:[],connect(){},disconnect(){},
      start(t){this.starts.push(t);},stop(t){this.stops.push(t);}};oscillators.push(o);return o;}};
  const audio=createXenAudioEngine({createContext:()=>ctx});
  await audio.prepare();
  const p=createProject([curve(),note('other',.5,1,550)]);
  const events=toAudioEvents(p,{audioStartSeconds:10.1,fromSeconds:.5});
  const tokens=audio.scheduleFrequencyVoices(events,{groupId:'transport',revision:audio.groupRevision('transport')});
  assert.equal(tokens.length,2);assert.equal(oscillators.length,2);
  const g=oscillators[0];close(g.frequency.value,220*Math.sqrt(2));
  assert.equal(g.frequency.events[1][0],'exp');close(g.frequency.events[1][1],440);
  close(g.frequency.events[1][2],10.6);
  close(oscillators[1].frequency.value,550);
  audio.cancelGroup('transport');
  assert.ok(oscillators.every(o=>o.stops.at(-1)===10));
  assert.deepEqual(audio.scheduleFrequencyVoices(events,{groupId:'transport',revision:0}),[]);
});
