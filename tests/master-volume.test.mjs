import test from 'node:test';
import assert from 'node:assert/strict';
import {createXenAudioEngine} from '../src/engine.mjs';
test('master gain is independent, post-protection, retained before initialization and ramped live',async()=>{
 const gains=[],shapers=[],dest={};
 const node=()=>({connect(target){this.target=target;},disconnect(){this.disconnected=true;}});
 const ctx={state:'running',currentTime:2,destination:dest,
   createGain(){const n={...node(),gain:{value:0,events:[],setTargetAtTime(...args){this.events.push(args);}}};gains.push(n);return n;},
   createWaveShaper(){const n=node();shapers.push(n);return n;},close(){this.state='closed';}};
 const audio=createXenAudioEngine({createContext:()=>ctx});
 assert.equal(audio.getMasterVolume(),1);audio.setMasterVolume(.4);await audio.prepare();
 assert.equal(gains[0].gain.value,.25);assert.equal(gains[1].gain.value,.4);
 assert.equal(shapers[0].target,gains[1]);assert.equal(gains[1].target,dest);
 audio.setMasterVolume(0);assert.deepEqual(gains[1].gain.events,[[0,2,.008]]);
 assert.equal(audio.getMasterVolume(),0);
 for(const v of [-1,1.1,NaN])assert.throws(()=>audio.setMasterVolume(v));
 await audio.dispose();assert.ok(gains[1].disconnected);
});
