// Real Chromium Web Audio PCM, not a mocked oscillator or a mathematical synthesizer.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {servePackage} from './serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import('playwright');
const browser = await playwright.chromium.launch({headless:true});
try {
  const page = await browser.newPage();
  // Real package modules from a virtual origin (the engine has relative imports since B.05.2).
  const url = (await servePackage(page)) + 'src/engine.mjs';
  const metrics = await page.evaluate(async url => {
    const {createXenAudioEngine} = await import(url);
    const sr=48000;
    const check=(ok,msg)=>{if(!ok)throw Error(msg);};
    const peak=(pcm,a=0,b=pcm.length/sr)=>{
      let p=0;for(let i=Math.floor(a*sr);i<Math.min(pcm.length,Math.floor(b*sr));i++)p=Math.max(p,Math.abs(pcm[i]));return p;
    };
    const crossings=(pcm,a,b)=>{
      const list=[];for(let i=Math.max(1,Math.ceil(a*sr));i<Math.floor(b*sr);i++)
        if(pcm[i-1]<=0&&pcm[i]>0)list.push((i-1-pcm[i-1]/(pcm[i]-pcm[i-1]))/sr);
      return list;
    };
    const cents=(actual,expected)=>1200*Math.log2(actual/expected);
    async function fixture(seconds=2) {
      const ctx=new OfflineAudioContext(1,Math.ceil(sr*seconds),sr);
      // Offline contexts do not resume before startRendering; scheduling uses the
      // real nodes and audio clock through this minimal readiness adapter.
      const adapter={state:'running',get currentTime(){return ctx.currentTime;},
        sampleRate:ctx.sampleRate,destination:ctx.destination,
        createGain:ctx.createGain.bind(ctx),createOscillator:ctx.createOscillator.bind(ctx),
        createWaveShaper:ctx.createWaveShaper.bind(ctx)};
      const errors=[];
      const engine=createXenAudioEngine({createContext:()=>adapter,onError:e=>errors.push(String(e))});
      await engine.prepare();
      return {engine,ctx,errors,async render(){const pcm=(await ctx.startRendering()).getChannelData(0);
        check(errors.length===0,errors.join(';'));check(pcm.every(Number.isFinite),'nonfinite PCM');return pcm;}};
    }
    const group={groupId:'transport'};
    const fixed=(hz,extra={})=>({voiceId:String(hz),frequencyHz:hz,onsetAudioSeconds:0.1,
      releaseAudioSeconds:1.1,gain:0.2,...extra});
    const out={sampleRate:sr};
    {
      const f=await fixture();f.engine.scheduleFrequencyVoices([fixed(317.25)],group);
      const pcm=await f.render(),z=crossings(pcm,.2,.95);
      const hz=(z.length-1)/(z.at(-1)-z[0]);
      out.staticHz=hz;out.staticErrorCents=cents(hz,317.25);
      check(Math.abs(out.staticErrorCents)<.1,'static tuning error '+out.staticErrorCents);
      check(peak(pcm,0,.09)===0,'early sound');check(peak(pcm,1.2,2)===0,'tail');
      check(peak(pcm,.2,.9)>.01,'missing sound');
    }
    {
      const f=await fixture();f.engine.scheduleFrequencyVoices([{
        voiceId:'glide',onsetAudioSeconds:.1,releaseAudioSeconds:1.1,gain:.2,
        pitchCurve:[{offsetSeconds:0,hz:220},{offsetSeconds:1,hz:880}]}],group);
      const pcm=await f.render(),z=crossings(pcm,.15,1.05),k=Math.log(4);
      let worst=0;
      for(let i=1;i<z.length;i++){
        const a=z[i-1],b=z[i],expected=220*(Math.exp(k*(b-.1))-Math.exp(k*(a-.1)))/(k*(b-a));
        worst=Math.max(worst,Math.abs(cents(1/(b-a),expected)));
      }
      out.curveCycles=z.length-1;out.curveMaxErrorCents=worst;
      check(z.length>200,'missing glide');check(worst<2,'glide tracking error '+worst);
      check(peak(pcm,1.2,2)===0,'curve tail');
    }
    {
      const f=await fixture(),h=f.engine.startVoiceHz(220,{gain:.2});
      const at=f.ctx.suspend(.35).then(()=>{h.retuneHz(440);return f.ctx.resume();});
      const end=f.ctx.suspend(.85).then(()=>{h.release();return f.ctx.resume();});
      const pcm=await f.render();await Promise.all([at,end]);
      const a=crossings(pcm,.1,.3),b=crossings(pcm,.55,.8);
      out.liveBeforeHz=(a.length-1)/(a.at(-1)-a[0]);
      out.liveAfterHz=(b.length-1)/(b.at(-1)-b[0]);
      check(Math.abs(cents(out.liveBeforeHz,220))<.1,'held frequency');
      check(Math.abs(cents(out.liveAfterHz,440))<.1,'held retune');
      check(peak(pcm,1,2)===0,'held release tail');
    }
    {
      const f=await fixture();
      const voices=Array.from({length:32},(_,i)=>fixed(220+i*3.1,{voiceId:'v'+i,gain:.35}));
      f.engine.scheduleFrequencyVoices(voices,group);
      const future=f.engine.scheduleFrequencyVoices([fixed(600,{onsetAudioSeconds:1.4,releaseAudioSeconds:1.8})],{groupId:'future'});
      future[0].cancel();
      const at=f.ctx.suspend(.5).then(()=>{f.engine.cancelGroup('transport');return f.ctx.resume();});
      const pcm=await f.render();await at;
      out.polyphonyPeak=peak(pcm);
      check(out.polyphonyPeak>.05&&out.polyphonyPeak<=.951,'polyphony peak');
      check(peak(pcm,.65,2)===0,'cancelled voices or future sound');
    }
    {
      const f=await fixture();f.engine.scheduleFrequencyVoices([fixed(220)],group);f.engine.stopAll();
      check(peak(await f.render())===0,'stop before onset must be silent');
    }
    {
      const f=await fixture();f.engine.scheduleFrequencyVoices([fixed(440,{releaseAudioSeconds:.101})],group);
      const pcm=await f.render();check(peak(pcm,.1,.17)>0,'short note missing');
      check(peak(pcm,.18,2)===0,'short note tail');
    }
    return out;
  },url);
  assert.equal(metrics.sampleRate,48000);
  console.log('Native Chromium PCM audit passed:', JSON.stringify(metrics));
} finally {await browser.close();}
