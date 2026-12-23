import { describe, expect, it } from 'vitest';
import { defaultStudioSettings, makeTrack, parseLyrics, type Clip, type Project } from './core';
import { applyVocalPreset } from './vocalPresets';
import { analyzePitchTrack, detectKey, processVoiceClip, renderStudioMix, studioCacheKey, type DetectedKey } from './studioFx';
import type { Pcm } from './audio';

const SR = 22050;
const clip: Clip = { id:'c1', sourceId:'voce', name:'voce', start:0, duration:3, sourceStart:0, fadeIn:0, fadeOut:0, active:true };
// Nota che scivola 210->250 Hz: Amount/Retune/Key/Scale devono cambiare pitch/PCM.
function glide(): Pcm {
  const n = 3*SR, x = new Float32Array(n); let phase=0;
  for(let i=0;i<n;i++){ const t=i/SR; const f=t<.2?210:t>2.6?250:210+40*(t-.2)/2.4; phase+=2*Math.PI*f/SR;
    const edge=Math.min(1,t/.05,(3-t)/.05);
    x[i]=.4*Math.max(0,edge)*(Math.sin(phase)+.4*Math.sin(2*phase)+.2*Math.sin(3*phase)+.12*Math.sin(2*Math.PI*6500*t))/1.7; }
  return {sampleRate:SR,channels:[x,x.slice()]};
}
function project(): Project {
  const track=makeTrack('Voce principale','Voce principale'); track.clips=[clip];
  const p={id:'p',title:'x',beatId:'b',bpm:140,offset:0,key:'La minore',text:'uno\ndue\n\ntre\nquattro',
    material:{filo:'',immagini:'',direzioni:'',frasi:'',note:''},tracks:[track],beatVolume:.9,beatPan:0,
    studio:{...defaultStudioSettings(),keyMode:'manuale',root:9,scale:'minore',autotuneScope:'tutto'},
    attacks:[],createdAt:1,updatedAt:1} as Project;
  applyVocalPreset(p,'rap-moderno',track.id); p.studio.keyMode='manuale'; p.studio.root=9; p.studio.scale='minore'; p.studio.autotuneScope='tutto';
  return p;
}
const diff=(a:Pcm,b:Pcm)=>{const n=Math.min(a.channels[0].length,b.channels[0].length);let s=0;for(let i=0;i<n;i++){const d=a.channels[0][i]-b.channels[0][i];s+=d*d;}return Math.sqrt(s/n);};
const rms=(p:Pcm,a=0,b=99)=>{const c=p.channels[0].subarray(Math.round(a*SR),Math.min(p.channels[0].length,Math.round(b*SR)));return Math.sqrt(c.reduce((s,v)=>s+v*v,0)/Math.max(1,c.length));};
function render(p:Project, key?:DetectedKey):Pcm {
  return processVoiceClip({source:glide(),clip,track:p.tracks[0],bpm:140,offset:0,
    settings:p.studio,key:key??{root:p.studio.root,scale:p.studio.scale,label:'x',confidence:1,source:'manuale'},
    groups:parseLyrics(p.text).groups}).pcm;
}
const clone=(p:Project)=>structuredClone(p);

describe('ZENO 2.8 ogni controllo cambia audio (regressione Alessandro)',()=>{
  it('Amount 0 vs 100 dopo preset: PCM e pitch diversi, 0 quasi originale',()=>{
    const a=project(); a.studio.tuneAmount=0;
    const b=project(); b.studio.tuneAmount=1; b.studio.tuneSpeed=1;
    const pa=render(a), pb=render(b);
    expect(diff(pa,pb)).toBeGreaterThan(.01);
    const pitch=(p:Pcm)=>{const tr=analyzePitchTrack(p.channels[0],SR);const vals=[...tr.frequency].filter((f,i)=>f>0&&tr.confidence[i]>.6);return vals[Math.floor(vals.length/2)];};
    expect(Math.abs(pitch(pa)-pitch(pb))).toBeGreaterThan(2);
  },60000);
  it('Hard vs Natural e Retune basso vs alto cambiano PCM',()=>{
    const hard=project(); hard.studio.tuneAmount=1; hard.studio.tuneSpeed=.96;
    const nat=project(); nat.studio.tuneAmount=1; nat.studio.tuneSpeed=.1;
    expect(diff(render(hard),render(nat))).toBeGreaterThan(.003);
  },60000);
  it('Key e Scale manuali cambiano PCM; Auto non resta bloccata dal vecchio key text',()=>{
    const a=project(); a.studio.tuneAmount=1; a.studio.tuneSpeed=1;
    const b=clone(a); b.studio.root=2; b.studio.scale='minore';
    const c=clone(a); c.studio.scale='cromatica';
    expect(diff(render(a),render(b))).toBeGreaterThan(.005);
    expect(diff(render(a),render(c))).toBeGreaterThan(.003);
    const auto=detectKey({settings:{...a.studio,keyMode:'automatica'},keyText:'',beat:glide(),voices:[]});
    expect(auto.source).not.toBe('testo');
  },60000);
  it('Compressor/EQ/Echo/Reverb slider dopo preset cambiano PCM misurabile',()=>{
    const base=project(); base.studio.autotuneEnabled=false;
    const renders:Record<string,Pcm>={};
    const variant=(name:string,fn:(p:Project)=>void)=>{const p=clone(base);fn(p);renders[name]=render(p);};
    variant('comp0',p=>{p.tracks[0].manual={...p.tracks[0].manual,chain:undefined,vocalPreset:undefined,fx:{...p.tracks[0].manual!.fx!,compressor:0}};});
    variant('comp1',p=>{p.tracks[0].manual={...p.tracks[0].manual,chain:undefined,vocalPreset:undefined,fx:{...p.tracks[0].manual!.fx!,compressor:1}};});
    variant('eq0',p=>{p.tracks[0].manual={...p.tracks[0].manual,chain:undefined,vocalPreset:undefined,fx:{...p.tracks[0].manual!.fx!,eq:0}};});
    variant('eq1',p=>{p.tracks[0].manual={...p.tracks[0].manual,chain:undefined,vocalPreset:undefined,fx:{...p.tracks[0].manual!.fx!,eq:1}};});
    variant('echo0',p=>{p.tracks[0].manual={...p.tracks[0].manual,chain:undefined,vocalPreset:undefined,delay:0,touched:[...(p.tracks[0].manual!.touched??[]),'delay']};});
    variant('echo1',p=>{p.tracks[0].manual={...p.tracks[0].manual,chain:undefined,vocalPreset:undefined,delay:1,touched:[...(p.tracks[0].manual!.touched??[]),'delay']};});
    variant('verb0',p=>{p.tracks[0].manual={...p.tracks[0].manual,chain:undefined,vocalPreset:undefined,reverb:0,touched:[...(p.tracks[0].manual!.touched??[]),'reverb']};});
    variant('verb1',p=>{p.tracks[0].manual={...p.tracks[0].manual,chain:undefined,vocalPreset:undefined,reverb:1,touched:[...(p.tracks[0].manual!.touched??[]),'reverb']};});
    for(const [a,b] of [['comp0','comp1'],['eq0','eq1'],['echo0','echo1'],['verb0','verb1']])
      expect(diff(renders[a],renders[b]),`${a}/${b}`).toBeGreaterThan(.002);
    expect(rms(renders.echo1,3,3.8)).toBeGreaterThan(rms(renders.echo0,3,3.8));
    expect(rms(renders.verb1,3,3.8)).toBeGreaterThan(rms(renders.verb0,3,3.8));
  },120000);
  it('cache key cambia per ogni controllo Auto-Tune/plugin/volume',()=>{
    const p=project(); const k0=studioCacheKey({project:p,mode:'mix',sourceIds:['voce']});
    const variants=[(x:Project)=>x.studio.tuneAmount=0,(x:Project)=>x.studio.tuneSpeed=.1,
      (x:Project)=>{x.studio.root=0;},(x:Project)=>{x.studio.scale='maggiore';},
      (x:Project)=>{x.tracks[0].volume=.2;},(x:Project)=>{x.tracks[0].manual!.fx!.compressor=0;},
      (x:Project)=>{x.tracks[0].manual!.delay=0;}];
    for(const fn of variants){const x=clone(p);fn(x);expect(studioCacheKey({project:x,mode:'mix',sourceIds:['voce']})).not.toBe(k0);}
  });
  it('export renderStudioMix usa Amount corrente, non preset vecchio',async()=>{
    const a=project(); a.studio.tuneAmount=0;
    const b=project(); b.studio.tuneAmount=1; b.studio.tuneSpeed=1;
    const beat={sampleRate:SR,channels:[new Float32Array(3*SR),new Float32Array(3*SR)]};
    const ra=await renderStudioMix({project:a,beat,sources:new Map([['voce',glide()]]),duration:3,mode:'mix'});
    const rb=await renderStudioMix({project:b,beat,sources:new Map([['voce',glide()]]),duration:3,mode:'mix'});
    expect(diff(ra.pcm,rb.pcm)).toBeGreaterThan(.005);
  },60000);
});
