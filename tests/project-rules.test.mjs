// B.05.8a — the optional `sound` section of xen-workstation-project-v1 (D-035 Q1): canonical round
// trips, byte identity of files without sound, strict rejection, unavailable definitions kept verbatim,
// loss report, recovery.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPitchContourProject,createSecondsEvent} from 'xencore/music';
import * as S from '../src/instruments.mjs';
import * as X from '../src/synthesis.mjs';
import {createPitchDocument,encodePitchDocument,decodePitchDocument,projectEventIds,emptySound,instrumentFor,SOUND_VERSION,createTransactionalRecovery} from 'xencore/project';
import {convertInstrument} from '../src/project.mjs';
import {soundReport} from '../src/project/instruments.mjs';

const ev=(id,start,pitch=10000)=>createSecondsEvent({id,start,duration:1,amplitude:.2,pitchCurve:[{offsetSeconds:0,pitch}]});
const project=()=>createPitchContourProject({events:[ev('a',0),ev('b',1,10700),ev('c',2,10400)]});
const plain=v=>JSON.parse(JSON.stringify(v));
// bell is a hybrid bank patch; ten and smp are saved instruments of retired definitions (XenSound D-049).
const bell=S.instantiate(X.bankEntry('xs.fm-bell').preset,{instanceId:'bell'});
const mapped=S.instantiate({definition:{id:'xs.additive',version:1},values:{spectrum:X.mappedSpectrum({kind:'ed',divisions:10,period:'2/1'},8)}},{instanceId:'ten'});
const tone=X.generateReferenceTone({referenceHz:220,seconds:1,count:4});
const manifest=await X.generatedManifest('xs.test-tone',tone,'generated test tone');
const sampler=S.instantiate({definition:{id:'xs.sample',version:1},values:{zones:[{assetId:'xs.test-tone',referenceHz:220,loHz:20,hiHz:20000,loDynamic:0,hiDynamic:1,gainDb:0,loop:null}]}},{instanceId:'smp'});
function richSound(){
 return {version:SOUND_VERSION,defaultInstrument:'bell',
  instruments:{bell:plain(bell),ten:plain(mapped),smp:plain(sampler)},
  events:{b:{instrument:'ten',expression:{automation:{'amp.level':{knots:[{t:0,v:-12},{t:.5,v:0}]}},
   modulators:[{type:'lfo',target:'pitch.offset',rateHz:5,depth:20}]}},c:{instrument:'smp'}},
  routing:{bell:'main'},mix:{buses:[{busId:'main',gainDb:-3,inserts:[{type:'delay',time:.25,feedback:.4}]}]},
  assets:{'xs.test-tone':plain(manifest)}};
}
const withSound=sound=>createPitchDocument({project:project(),sound});
const reencode=text=>encodePitchDocument(decodePitchDocument(text));

test('a project without sound writes no sound key and round-trips byte for byte; an empty sound is the same file', () => {
 const plainText=encodePitchDocument(createPitchDocument({project:project()}));
 assert.ok(!Object.hasOwn(JSON.parse(plainText),'sound'));
 assert.deepEqual(Object.keys(JSON.parse(plainText)),['format','pitchContext','music','rhythm']);
 assert.equal(reencode(plainText),plainText);
 assert.equal(encodePitchDocument(withSound(emptySound())),plainText,'an empty sound section is not written');
 assert.equal(decodePitchDocument(plainText).sound,null);
});

test('a project with sound round-trips byte for byte and keeps every field (instances, provenance, expression, routing, mix, assets)', () => {
 const doc=withSound(richSound()),text=encodePitchDocument(doc);
 assert.equal(reencode(text),text);
 const back=decodePitchDocument(text).sound;
 assert.equal(back.defaultInstrument,'bell');
 assert.deepEqual(back.instruments.bell.presetOrigin,{presetId:'xs.fm-bell'},'preset provenance kept (D-006)');
 assert.deepEqual(plain(back.instruments.ten.values.spectrum),plain(mapped.values.spectrum),'frozen derivation kept exactly (D-010)');
 assert.equal(back.events.b.expression.automation['amp.level'].knots.length,2);
 assert.equal(back.events.b.expression.modulators[0].target,'pitch.offset');
 assert.equal(back.routing.bell,'main');
 assert.equal(back.mix.buses[0].inserts[0].type,'delay');
 assert.equal(back.assets['xs.test-tone'].sha256,manifest.sha256);
 assert.equal(instrumentFor(back,'a').instanceId,'bell','events without an entry play the default instrument');
 assert.equal(instrumentFor(back,'b').instanceId,'ten');
 assert.equal(instrumentFor(null,'a'),null,'no sound: the built-in basic oscillator');
 // Musical sections are exactly those of the same project without sound.
 const bare=JSON.parse(encodePitchDocument(createPitchDocument({project:project()}))),full=JSON.parse(text);
 for(const k of ['format','pitchContext','music','rhythm'])assert.deepEqual(full[k],bare[k]);
});

test('strict rejection: version, fields, references, identities, corrupt instances, sample manifests, routing', () => {
 const bad=(mutate,pattern)=>{const raw=JSON.parse(encodePitchDocument(withSound(richSound())));mutate(raw.sound,raw);
  assert.throws(()=>decodePitchDocument(JSON.stringify(raw)),pattern);};
 bad(s=>{s.version=2;},/sound\.version/);
 bad(s=>{s.extra=1;},/\$\.sound: unexpected or missing/);
 bad(s=>{delete s.routing;},/\$\.sound: unexpected or missing/);
 bad(s=>{s.events.zzz={instrument:'bell'};},/events\.zzz: no event/);
 bad(s=>{s.events.a={instrument:'nope'};},/events\.a\.instrument: unknown instrument/);
 bad(s=>{s.events.a={};},/empty sound entry/);
 bad(s=>{s.defaultInstrument='nope';},/defaultInstrument/);
 bad(s=>{s.instruments.bell.instanceId='other';},/must equal its key/);
 bad(s=>{s.instruments.bell.values['a.level']=-1;},/instruments\.bell/);
 bad(s=>{delete s.instruments.bell.values['a.level'];},/incomplete parameter snapshot/);
 bad(s=>{s.assets={};},/has no manifest/);
 bad(s=>{s.routing.ten='nowhere';},/unknown bus/);
 bad(s=>{s.events.b.expression.automation['amp.level'].knots[1].t=0;},/increase strictly/);
 bad(s=>{s.events.b.expression.automation['no.such']={knots:[{t:0,v:0}]};},/unknown automation target/);
 bad(s=>{s.mix.buses[0].inserts[0].feedback=.99;},/feedback/);
 bad(s=>{s.assets['xs.test-tone'].licence.spdx='';},/licence/);
 bad((s,raw)=>{raw.music.events.splice(1,1);},/events\.b: no event/);
 // Prototype keys cannot sneak in through maps.
 const raw=JSON.parse(encodePitchDocument(withSound(richSound())));
 const text=JSON.stringify(raw).replace('"routing":{"bell":"main"}','"routing":{"bell":"main","__proto__":"main"}');
 assert.throws(()=>decodePitchDocument(text),/prohibited record key|forbidden key/);
});

test('an instrument whose definition this build lacks is kept verbatim, plays as unavailable, and round-trips unchanged', () => {
 const sound=richSound();
 sound.instruments.future={instanceId:'future',name:'Future engine',definition:{id:'xs.granular',version:3},values:{grains:64,anything:[1,2]},presetOrigin:null};
 sound.events.a={instrument:'future'};
 const text=encodePitchDocument(withSound(sound));
 assert.equal(reencode(text),text);
 const back=decodePitchDocument(text).sound;
 assert.deepEqual(plain(back.instruments.future),sound.instruments.future);
 const report=soundReport(back,['a','b','c'],{assetAvailable:()=>true});
 assert.deepEqual(plain(report.unavailableInstruments),[{instanceId:'future',name:'Future engine',definition:'xs.granular@3',eventIds:['a']}]);
 assert.equal(report.ok,false);
});

test('loss report: missing sample assets and inactive lanes are listed; nothing is lost silently', () => {
 const sound=richSound();
 sound.instruments.sine=plain(S.instantiate(S.getPreset('xs.reference-sine'),{instanceId:'sine'}));
 sound.events.a={instrument:'sine',expression:{automation:{'filter.cutoff':{knots:[{t:0,v:100}]}}}};   // the plain oscillator takes no expression
 const s=withSound(sound).sound;
 const report=soundReport(s,['a','b','c'],{assetAvailable:()=>false});
 assert.deepEqual(plain(report.missingAssets),[{assetId:'xs.test-tone',instanceIds:['smp'],eventIds:['c']}]);
 assert.deepEqual(plain(report.inactiveLanes),[{eventId:'a',target:'filter.cutoff',instanceId:'sine'}]);
 assert.equal(soundReport(s,['a','b','c'],{assetAvailable:()=>true}).missingAssets.length,0);
 const ok=withSound({...richSound(),events:{}}).sound;
 assert.equal(soundReport(ok,['a','b','c'],{assetAvailable:()=>true}).ok,true);
 assert.equal(soundReport(null,['a']).ok,true);
});

test('documents reject sound entries for events that no longer exist (lifecycle invariant)', () => {
 const doc=withSound(richSound());
 const fewer=createPitchContourProject({events:[ev('a',0),ev('c',2,10400)]});
 assert.throws(()=>createPitchDocument({project:fewer,sound:doc.sound}),/events\.b: no event/);
 assert.deepEqual(projectEventIds(doc.project),['a','b','c']);
});

test('recovery stores and restores a sound-carrying document exactly', async () => {
 let raw=null;
 const store={read:async()=>raw,async compareAndSwap(expected,next){if(raw!==expected)return false;raw=next;return true;}};
 const recovery=await createTransactionalRecovery({store,nonce:()=>'n',now:()=>1});
 const doc=withSound(richSound());
 recovery.queue(doc,true);assert.equal(await recovery.flush(),true);
 const reopened=await createTransactionalRecovery({store,nonce:()=>'m',now:()=>2});
 const ticket=await reopened.read('current');
 assert.equal(encodePitchDocument(ticket.value),encodePitchDocument(doc));
});

test('retired definitions (XenSound D-049): saved instruments round-trip unchanged; converting one is an explicit edit', () => {
 const doc=withSound(richSound()),text=encodePitchDocument(doc);
 assert.equal(reencode(text),text);
 assert.equal(decodePitchDocument(text).sound.instruments.ten.definition.id,'xs.additive');
 const converted=convertInstrument(doc.sound,'ten');
 const ten=converted.instruments.ten;
 assert.deepEqual(plain(ten.definition),{id:'xs.hybrid',version:1});
 assert.equal(ten.instanceId,'ten');
 assert.equal(ten.name,doc.sound.instruments.ten.name);
 assert.deepEqual(plain(converted.events),plain(doc.sound.events));
 assert.deepEqual(plain(converted.routing),plain(doc.sound.routing));
 assert.equal(converted.instruments.bell,doc.sound.instruments.bell);
 const reopened=decodePitchDocument(encodePitchDocument(withSound(converted))).sound;
 assert.deepEqual(plain(reopened.instruments.ten),plain(ten));
 // Edited hybrid values replace the converted ones; a hybrid instrument is not converted again.
 const edited=convertInstrument(doc.sound,'ten',{...ten.values,'output.level':ten.values['output.level']/2});
 assert.equal(edited.instruments.ten.values['output.level'],ten.values['output.level']/2);
 assert.throws(()=>convertInstrument(converted,'ten'),/not of a retired definition/);
 assert.throws(()=>convertInstrument(doc.sound,'nope'),/Unknown instrument/);
});
