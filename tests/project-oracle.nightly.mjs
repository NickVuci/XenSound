// B.05.8b — seeded sound/music interleaving oracle (proposal §3.2, D-035 Q2).
// Two sessions run the same musical commands; only one also receives sound edits. After every step:
//  * the musical sections (format, pitchContext, music, rhythm) of the two are byte-identical
//    (sound never changes music);
//  * the sound section equals an independent model: sound edits applied by the model, entries of
//    deleted events removed, left-edge resizes shifting event-time lanes (D-030), nothing else;
//  * undo/redo walks one shared history in which each sound edit is one entry.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as music from 'xencore/music';
import * as rhythm from 'xencore/rhythm';
import * as S from '../src/instruments.mjs';
import * as X from '../src/synthesis.mjs';
import * as P from 'xencore/project';
import {createPitchDocument,encodePitchDocument,decodePitchDocument,createPitchWorkstationSession} from 'xencore/project';
import '../src/project.mjs';
import {trimInstrument} from '../src/project/instruments.mjs';

const OPS=3000,LIMIT=64;
const plain=v=>JSON.parse(JSON.stringify(v));
const ev=(id,start,pitch=6000)=>music.createSecondsEvent({id,start,duration:1,amplitude:.2,pitchCurve:[{offsetSeconds:0,pitch},{offsetSeconds:.5,pitch:pitch+50}]});
const tempo=bpm=>rhythm.createTempoMap({points:[{beat:0,bpm,interpolation:'step'}]});
function fixture(){
 return createPitchDocument({project:music.createPitchContourProject({tempoMap:tempo(90),events:['e0','e1','e2','e3'].map((id,i)=>ev(id,i*1.5,6000+i*200))})});
}
const PRESETS=['xs.fm-bell','xs.pm-keys','xs.additive-harmonic'].filter(id=>X.bankEntry(id));
const musicPart=text=>{const w=JSON.parse(text);delete w.sound;return JSON.stringify(w);};
const soundPart=doc=>doc.sound===null?null:JSON.stringify(doc.sound);

test('sound edits interleaved with musical edits: music bytes untouched, sound follows its events, one shared history', () => {
 assert.ok(PRESETS.length>=2,'presets available');
 let seed=0x5d0b;const random=n=>{seed=(seed*1103515245+12345)>>>0;return (seed>>>16)%n;},pick=a=>a[random(a.length)];
 const h=createPitchWorkstationSession(fixture(),{limit:LIMIT}),twin=createPitchWorkstationSession(fixture(),{limit:LIMIT});
 // Independent model: the expected sound (plain data or null) and a history of (sound, musical?) entries.
 let model=null;const past=[],future=[];
 const ids=()=>h.snapshot().value.project.events.map(e=>e.event?.id??e.id);
 const seconds=(doc,id)=>music.realizePitchContourProject(doc.project).events.find(x=>x.id===id).duration;
 let next=4,newInst=0;const counts={};
 const record=(before,musical)=>{past.push({model:before,musical});if(past.length>LIMIT)past.shift();future.length=0;};
 const check=label=>{
  const a=h.snapshot().value,b=twin.snapshot().value,ta=encodePitchDocument(a);
  assert.equal(musicPart(ta),encodePitchDocument(b),'music identical to the sound-free twin after '+label);
  assert.equal(soundPart(a),model===null?null:JSON.stringify(createPitchDocument({project:a.project,sound:model}).sound),'sound matches the model after '+label);
  assert.equal(encodePitchDocument(decodePitchDocument(ta)),ta,'canonical round trip after '+label);
 };
 for(let step=0;step<OPS;step++){
  const doc=h.snapshot().value,live=ids();
  const kind=live.length===0?'draw':pick(['add','add','assign','assign','default','expr','expr','trim','unique','unused','clear',
   'gain','move','resize-left','resize-right','resize-left','delete','draw','tempo','undo','undo','redo']);
  counts[kind]=(counts[kind]??0)+1;
  const before=model;
  const sound=(fn,label)=>{
   let expected;
   try{expected=fn(model);}catch(e){assert.throws(()=>h.editSound(fn,label));counts.refused=(counts.refused??0)+1;return;}
   const normal=createPitchDocument({project:doc.project,sound:expected}).sound;
   const changed=h.editSound(fn,label);
   assert.equal(changed,JSON.stringify(normal)!==JSON.stringify(doc.sound));
   if(changed){record(before,false);model=normal===null?null:plain(normal);}
  };
  const musical=op=>{
   let p;
   try{p=h.prepare(op);}catch(e){assert.throws(()=>twin.prepare(op),{message:e.message});counts.refused=(counts.refused??0)+1;return;}
   const q=twin.prepare(op),changed=h.commit(p);
   assert.equal(twin.commit(q),changed);
   if(!changed)return;
   record(before,true);
   const after=h.snapshot().value,alive=new Set(ids());
   if(model){
    let events=Object.fromEntries(Object.entries(model.events).filter(([id])=>alive.has(id)));
    if(op.kind==='resize'&&op.side==='left'&&events[op.id]?.expression){
     const o=seconds(doc,op.id),n=seconds(after,op.id);
     if(o!==n)counts.shifted=(counts.shifted??0)+1;
     if(o!==n)events={...events,[op.id]:{...events[op.id],expression:plain(X.resizeExpression(events[op.id].expression,{oldDuration:o,newDuration:n,anchor:'end'}))}};
    }
    const m={...model,events};
    const normal=createPitchDocument({project:after.project,sound:m}).sound;
    model=normal===null?null:plain(normal);
   }
  };
  if(kind==='add'){
   const preset=pick(PRESETS),inst=S.instantiate(X.bankEntry(preset).preset,{instanceId:'i'+(newInst++)});
   sound(s=>P.addInstrument(s,inst),'Add instrument');
  }else if(kind==='assign'){
   const insts=model?Object.keys(model.instruments):[];
   const target=random(4)===0||!insts.length?null:pick(insts),chosen=live.filter(()=>random(2));
   sound(s=>P.assignInstrument(s,chosen,target),'Assign');
  }else if(kind==='default'){
   const insts=model?Object.keys(model.instruments):[];
   const target=insts.length&&random(3)?pick(insts):null;
   sound(s=>P.setDefaultInstrument(s,target),'Default instrument');
  }else if(kind==='expr'){
   const id=pick(live),t=(1+random(9))/10;
   const expr=random(4)===0?null:{automation:{'amp.level':{knots:[{t:0,v:-12+random(6)},{t,v:-random(6)}]}},modulators:[]};
   sound(s=>P.setExpression(s,id,expr),'Expression');
  }else if(kind==='trim'){
   const insts=model?Object.keys(model.instruments):[];
   if(insts.length){const id=pick(insts),d=random(2)?1.5:-1.5;sound(s=>trimInstrument(s,id,d),'Level');}
  }else if(kind==='unique'){
   const insts=model?Object.keys(model.instruments):[];
   if(insts.length){const id=pick(insts),nid='u'+(newInst++),chosen=[pick(live)];sound(s=>P.makeUnique(s,chosen,id,nid),'Make unique');}
  }else if(kind==='unused'){
   sound(s=>P.removeUnusedInstruments(s),'Remove unused');
  }else if(kind==='clear'){
   if(random(4)===0)sound(()=>null,'Clear sound');
  }else if(kind==='gain'){
   musical({kind:'gain',ids:[pick(live)],amplitude:(1+random(8))/20});
  }else if(kind==='move'){
   musical({kind:'move',ids:[pick(live)],time:{domain:'seconds',delta:(random(2)?1:-1)*(1+random(4))/8},deltaCents:random(3)*10});
  }else if(kind==='resize-left'||kind==='resize-right'){
   const id=pick(live),e=doc.project.events.find(x=>(x.event?.id??x.id)===id),n=e.event??e;
   const side=kind==='resize-left'?'left':'right';
   const edge=side==='left'?n.start+(random(2)?.25:-.25):n.start+n.duration+(random(2)?.25:-.25);
   if(side==='left'&&edge>=n.start+n.duration-.05||side==='right'&&edge<=n.start+.05)continue;
   musical({kind:'resize',id,side,edge});
  }else if(kind==='delete'){
   musical({kind:'delete',ids:[pick(live)]});
  }else if(kind==='draw'){
   musical({kind:'draw',event:ev('e'+(next++),random(20)/4,5000+random(30)*100)});
  }else if(kind==='tempo'){
   musical({kind:'tempo',tempoMap:tempo(60+random(9)*10)});
  }else if(kind==='undo'){
   const ok=h.undo();assert.equal(ok,past.length>0);
   if(ok){const prev=past.pop();future.push({model,musical:prev.musical});
    // The twin undoes only musical entries (sound entries have no twin counterpart).
    if(prev.musical)assert.equal(twin.undo(),true);
    model=prev.model;}
  }else if(kind==='redo'){
   const ok=h.redo();assert.equal(ok,future.length>0);
   if(ok){const nxt=future.pop();past.push({model,musical:nxt.musical});
    if(nxt.musical)assert.equal(twin.redo(),true);
    model=nxt.model;}
  }
  check(`step ${step} (${kind})`);
 }
 for(const k of ['add','assign','expr','delete','resize-left','undo','redo'])assert.ok(counts[k]>20,k+' exercised');
 assert.ok(counts.refused>=10,'refused commands exercised');
 assert.ok(counts.shifted>=10,'left resizes of events with expression exercised');
 console.log('SOUND_ORACLE '+JSON.stringify({operations:OPS,seed:'0x5d0b',counts}));
});
