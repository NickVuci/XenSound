import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduleInWindows,stereoWav} from '../src/project/render.mjs';

test('WAV starts after compensated latency and interleaves stereo PCM',()=>{
 const samples=[[0,1,.25,0],[0,-1,-.25,0]];
 const bytes=stereoWav({sampleRate:48000,getChannelData:i=>samples[i]},1,3);
 const header=new DataView(bytes.buffer);
 assert.equal(bytes.length,52);
 assert.equal(new TextDecoder().decode(bytes.slice(0,4)),'RIFF');
 assert.equal(header.getUint32(4,true),44);
 assert.equal(header.getUint16(22,true),2);
 assert.equal(header.getUint32(24,true),48000);
 assert.equal(header.getUint16(34,true),16);
 assert.equal(header.getUint32(40,true),8);
 assert.deepEqual([44,46,48,50].map(i=>header.getInt16(i,true)),[32767,-32767,8192,-8192]);
});
test('nonfinite render samples cannot silently become silence',()=>{
 assert.throws(()=>stereoWav({sampleRate:48000,getChannelData:()=>[NaN]},0,1),/Non-finite/);
});

// Chunked export scheduling (XenSound audit F-03 / G-1.1) on a fake suspendable context.
function suspendable(seconds){
 const pending=[];
 return {ctx:{length:seconds*48000,sampleRate:48000,suspends:[],resumes:0,
  suspend(t){this.suspends.push(t);return new Promise(r=>pending.push(r));},resume(){this.resumes++;return Promise.resolve();}},
  async step(){const r=pending.shift();r();await new Promise(r=>setImmediate(r));}};
}
const at=(...onsets)=>onsets.map((o,i)=>({voiceId:'v'+i,onsetAudioSeconds:o}));
test('export schedules each window while the render is suspended before it',async()=>{
 const f=suspendable(4),batches=[],errors=[];
 scheduleInWindows(f.ctx,at(3.1,0,1.2,1.3,2.6,0.5),batch=>batches.push(batch.map(e=>e.onsetAudioSeconds)),errors);
 assert.deepEqual(batches,[[0,0.5,1.2]]);   // [0, 1.25) before rendering
 assert.deepEqual(f.ctx.suspends,[1]);
 await f.step();assert.deepEqual(batches.at(-1),[1.3]);   // [1.25, 2.25)
 await f.step();assert.deepEqual(batches.at(-1),[2.6,3.1]);   // [2.25, 3.25)
 assert.deepEqual(f.ctx.suspends,[1,2],'no suspend once every note is scheduled');
 assert.equal(f.ctx.resumes,2);assert.deepEqual(errors,[]);
});
test('without suspend, or with chunked:false, every note is scheduled before rendering',()=>{
 for(const [ctx,options] of [[{length:48000,sampleRate:48000},{}],[suspendable(4).ctx,{chunked:false}]]){
  const batches=[];
  scheduleInWindows(ctx,at(2,0,1),batch=>batches.push(batch.length),[],options);
  assert.deepEqual(batches,[3]);
 }
});
test('the render resumes only once the window\'s voices are ready, with the next suspend already armed',async()=>{
 const f=suspendable(4),errors=[];let release;
 const ready=()=>new Promise(r=>{release=r;});
 scheduleInWindows(f.ctx,at(0,1.5,2.5),()=>{},errors,{ready});
 await f.step();
 assert.equal(f.ctx.resumes,0,'waiting for ready()');
 assert.deepEqual(f.ctx.suspends,[1]);
 release();await new Promise(r=>setImmediate(r));
 assert.equal(f.ctx.resumes,1);
 assert.deepEqual(f.ctx.suspends,[1,2],'the next window is armed before resuming');
 assert.deepEqual(errors,[]);
});
test('a failing window is reported and the render still resumes',async()=>{
 const f=suspendable(4),errors=[];
 scheduleInWindows(f.ctx,at(0,2),batch=>{if(batch[0].onsetAudioSeconds>1)throw Error('over budget');},errors);
 await f.step();
 assert.match(String(errors[0]),/over budget/);
 assert.equal(f.ctx.resumes,1);
 assert.deepEqual(f.ctx.suspends,[1],'no further windows after an error');
});
