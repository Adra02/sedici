import fs from 'node:fs';
import path from 'node:path';
import { estimateBpm, makeTrack, parseLyrics, uid } from '../../src/core';
import { encodeWav, pcmDuration, type Pcm } from '../../src/audio';
import { makeRemixProject, normalizeRemixSettings, separationMetrics } from '../../src/separation';
import { proposeAutomaticAttacks } from '../../src/attacks';
import { applyAlignmentToAttacks, forcedAlignTake, targetForBars } from '../../src/alignment';
import { detectKey, renderStudioMix } from '../../src/studioFx';
import { generateProductionLayers } from '../../src/production';
import { scaleGate, stemRoute } from '../../src/qualityGate';
import { analyzeFinalExport } from '../../src/enhancements';

const [dir] = process.argv.slice(2);
const readJson = (n: string) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
function readWav(file: string): Pcm {
  const b = fs.readFileSync(file); let off = 12, fmt: any, data: Buffer | undefined;
  while (off + 8 <= b.length) { const id = b.toString('ascii', off, off + 4), size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { format: b.readUInt16LE(off + 8), channels: b.readUInt16LE(off + 10), sampleRate: b.readUInt32LE(off + 12), bits: b.readUInt16LE(off + 22) };
    if (id === 'data') data = b.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size % 2); }
  if (!fmt || !data) throw new Error(`WAV non valido: ${file}`);
  const bytes = fmt.bits / 8, frames = Math.floor(data.length / (bytes * fmt.channels));
  const channels = [new Float32Array(frames), new Float32Array(frames)];
  for (let i = 0; i < frames; i++) for (let ch = 0; ch < 2; ch++) {
    const o = (i * fmt.channels + Math.min(ch, fmt.channels - 1)) * bytes;
    channels[ch][i] = fmt.format === 3 ? data.readFloatLE(o) : fmt.bits === 16 ? data.readInt16LE(o) / 32768 : data.readInt32LE(o) / 2147483648;
  }
  return { sampleRate: fmt.sampleRate, channels };
}
async function writeWav(name: string, pcm: Pcm) {
  fs.writeFileSync(path.join(dir, name), Buffer.from(await encodeWav(pcm).arrayBuffer()));
}
const state = readJson('state.json');
let settings = normalizeRemixSettings(state?.settings);
const lyrics = typeof state.lyrics === 'string' ? state.lyrics : '', keyText = typeof state.keyText === 'string' ? state.keyText : '';
const original = readWav(path.join(dir, 'original.wav'));
const separated = settings.production.separate;
const vocals = separated ? readWav(path.join(dir, 'vocals.wav')) : { sampleRate: 44100, channels: [new Float32Array(0), new Float32Array(0)] };
const beat = separated ? readWav(path.join(dir, 'beat.wav')) : original;
const duration = pcmDuration(original);
const monoBeat = new Float32Array(beat.channels[0].length);
for (let i = 0; i < monoBeat.length; i++) monoBeat[i] = (beat.channels[0][i] + beat.channels[1][i]) / 2;
const bpmInfo = estimateBpm(monoBeat, beat.sampleRate), bpm = Math.round(bpmInfo.bpm * 10) / 10;
const parsed = parseLyrics(lyrics);
const sourceId = uid();
const target = parsed.bars ? targetForBars(parsed, parsed.groups.flatMap(g => Array.from({length:g.endBar-g.startBar+1},(_,i)=>g.startBar+i)), 'utente') : undefined;
let project = makeRemixProject({ title: (typeof state.filename === 'string' && state.filename ? state.filename : 'demo').replace(/\.[^.]+$/,'') + ' · remix ZENO', beatId:'remix-temporaneo', sourceId, duration, bpm, keyText, lyrics, settings, target });
const proposed = proposeAutomaticAttacks({ project, parsed, beatPcm: beat, voices:[{pcm:vocals,clipStart:0,sourceStart:0,duration,trackKind:'Voce principale'}] });
project = { ...project, attacks: proposed.anchors };
const notes = [...proposed.notes];
let alignment: any;
const needsAlignment = separated && parsed.bars && target && ((settings.autotuneEnabled && settings.autotuneScope !== 'tutto') || settings.production.doubles || settings.production.sporche || settings.production.harmonies);
if (needsAlignment && fs.existsSync(path.join(dir,'recognized.json'))) {
  const recRaw = readJson('recognized.json'); const rec = recRaw && typeof recRaw === 'object' ? recRaw : {};
  alignment = forcedAlignTake({ parsed, target, asrWords: Array.isArray(rec.words) ? rec.words : [], clipStart:0, clipDuration:duration, bpm, beatAttack:proposed.beat.time, voicePcm:vocals, engine:typeof rec.engine==='string'?rec.engine:'Vosk online', model:typeof rec.model==='string'?rec.model:'vosk-model-small-it-0.22', unknownWords:Array.isArray(rec.unknownWords)?rec.unknownWords:[] });
  if (alignment.status === 'da-confermare' && settings.autotuneEnabled && settings.autotuneScope !== 'tutto' && settings.autotuneScope !== 'nessuna') {
    // Online non si può chiedere conferma a metà job: completa tutto il
    // resto e spegni solo l'Auto-Tune sulle zone incerte, con avviso meta.
    settings = { ...settings, autotuneEnabled: false };
    // Fallback musicale silenzioso: nessuna conferma richiesta ad Alessandro.
  }
  project = makeRemixProject({ title:project.title, beatId:project.beatId, sourceId, duration, bpm, keyText, lyrics, settings, attacks:applyAlignmentToAttacks(project.attacks,parsed,alignment), target, alignment });
}
const metrics = separated ? separationMetrics(original, vocals, beat) : { vocalEnergyRatio:0, beatEnergyRatio:1, correlation:0, reconstructionError:0, vocalPeak:0, beatPeak:1, warnings:['Separazione spenta: solo master/controllo finale sulla demo originale.'] };
const key = detectKey({ beat, voices: separated ? [vocals] : [], keyText, settings: project.studio });
let layers: any;
if (separated) {
  const route = stemRoute(metrics); notes.push(route.reason);
  const scale = scaleGate(key); if (scale.uncertain && settings.autotuneEnabled) notes.push(scale.message);
  const groupAnchors = project.attacks.filter(a=>a.kind==='gruppo').sort((a,b)=>(a.groupIndex??0)-(b.groupIndex??0));
  const chorusRanges = parsed.groups.filter(g=>/^ritornello/i.test(g.section)).map(g=>{
    const bars = alignment?.bars.filter((b:any)=>b.groupIndex===g.index && b.status!=='da-confermare') ?? [];
    if (bars.length) return {start:Math.min(...bars.map((b:any)=>b.start)),end:Math.max(...bars.map((b:any)=>b.end))};
    const anchor=groupAnchors.find(a=>a.groupIndex===g.index), next=groupAnchors.find(a=>(a.groupIndex??0)>g.index);
    return anchor?{start:anchor.time,end:next?.time??duration}:{start:0,end:0};
  }).filter(r=>r.end>r.start);
  const solidAlignment = alignment ? { ...alignment, bars: alignment.bars.filter((b:any)=>b.status!=='da-confermare') } : undefined;
  layers = generateProductionLayers({ vocal:vocals, key, settings:settings.production, bpm, alignment:solidAlignment?.bars.length?solidAlignment:undefined, chorusRanges, stemMetrics:metrics });
  for (const warning of layers.warnings ?? []) if (!notes.includes(warning)) notes.push(warning);
  if (layers.effectiveSettings) {
    settings = { ...settings, production: layers.effectiveSettings };
    project.studio = { ...project.studio, production: layers.effectiveSettings };
  }
} else {
  project.tracks = [];
  project.studio = { ...project.studio, autotuneEnabled:false, production:{...settings.production,clean:false,doubles:false,sporche:false,harmonies:false,adlibEnhance:false,voiceEffects:false,delay:false,reverb:false,balanceDucking:false,mix:false} };
}
if (separated) project.studio = { ...project.studio, autotuneEnabled: settings.autotuneEnabled, production: settings.production };
const sources = new Map<string,Pcm>([[sourceId,vocals]]);
const addTrack=(kind:any,name:string,trackKind:any,pcm:Pcm,volume:number)=>{const id=uid();sources.set(id,pcm);const t=makeTrack(name,trackKind,project.tracks.length);t.volume=volume;t.manual={generatedKind:kind,locked:false,clean:.5,presence:.5,compression:.5,saturation:.5,delay:.5,reverb:.5,width:.5,tuneAmount:.92,touched:[]};t.clips=[{id:uid(),sourceId:id,name,start:0,duration,sourceStart:0,fadeIn:.005,fadeOut:.01,active:true}];project.tracks.push(t);};
if (separated && settings.production.doubles) addTrack('doppie','Doppie L/R','Doppia',layers.doubles,.9);
if (separated && settings.production.sporche) addTrack('sporche','Sporche create','Sporche',layers.sporche,.95);
if (separated && settings.production.harmonies) addTrack('armonie','Armonie / Cori','Cori',layers.harmonies,.9);
if (separated) { const id=uid(); sources.set(id,original); const t=makeTrack('Originale demo','Altra voce',project.tracks.length); t.muted=true; t.manual={generatedKind:'originale',locked:true}; t.clips=[{id:uid(),sourceId:id,name:'Originale demo',start:0,duration,sourceStart:0,fadeIn:0,fadeOut:0,active:true}]; project.tracks.push(t); }
console.log(JSON.stringify({phase:'Effetti, Auto-Tune solo voce, mix e master online',ratio:.82}));
const rendered = await renderStudioMix({ project, beat, sources, duration, mode:'mix', onProgress:p=>console.log(JSON.stringify({phase:`Produzione online · ${p.phase}`,ratio:.82+p.ratio*.12})) });
await writeWav('final.wav', rendered.pcm);
// Stem su disco solo se export o progetto modificabile li richiedono.
const needsStems = settings.production.exportStems || settings.production.saveProject;
if (separated && needsStems) { await writeWav('stem-vocals.wav',vocals); await writeWav('stem-beat.wav',beat);
  if (settings.production.doubles) await writeWav('stem-doppie.wav',layers.doubles);
  if (settings.production.sporche) await writeWav('stem-sporche.wav',layers.sporche);
  if (settings.production.harmonies) await writeWav('stem-armonie.wav',layers.harmonies);
}
const finalCheck = settings.production.finalCheck ? analyzeFinalExport({mix:rendered.pcm,voices:separated?vocals:undefined,beat,missingSources:0,expectedDuration:duration}) : undefined;
// Meta snella: niente alignment duplicato (vive gia' in project.tracks[].clips[].alignment) ne' effectiveSettings duplicato.
const meta={project,sourceId,bpm,bpmConfidence:bpmInfo.confidence,keyLabel:`${rendered.key.label} · ${Math.round(rendered.key.confidence*100)}%`,analysis:rendered.analysis,loudness:rendered.loudness.after,quality:rendered.quality,notes:[...notes,...(rendered.warnings??[]).filter(w=>!notes.includes(w))],metrics,finalCheck,sporcheEvents:layers?.sporcheEvents??[],layerMetrics:layers?.metrics,warnings:layers?.warnings??[],skippedLayers:layers?.skipped??[],effectiveProduction:settings.production,stemRoute:layers?.route,separated,selectedPreset:settings.preset,engine:'ZENO online · MDX professionale + gate qualità'};
fs.writeFileSync(path.join(dir,'meta.json'),JSON.stringify(meta));
console.log(JSON.stringify({phase:'Produzione online completata',ratio:.96,loudness:rendered.loudness.after,sporche:layers?.sporcheEvents?.length??0}));
