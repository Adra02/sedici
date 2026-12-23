import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { get, list, put, del } from '@vercel/blob';
const jobId=process.argv[2]||process.env.JOB_ID;
const pythonBin=process.env.ZENO_PYTHON||'python3';
if(!jobId) throw new Error('job_id mancante');
const dir=fs.mkdtempSync('/tmp/zeno-job-');
const secret=process.env.ZENO_WORKER_SECRET||'';
const sig=crypto.createHmac('sha256',secret).update('zeno-worker-v1').digest('hex');
let lastRatio=0;
async function progress(phase,ratio,status='running',extra={}){
  lastRatio=Math.max(lastRatio,Math.min(1,ratio));
  console.log(`${Math.round(lastRatio*100)}% ${phase}`);
  if(!process.env.ZENO_API_URL) return;
  await fetch(`${process.env.ZENO_API_URL.replace(/\/$/,'')}/api/worker/progress`,{method:'POST',
    headers:{'content-type':'application/json','x-zeno-worker':sig},
    body:JSON.stringify({jobId,phase,ratio:lastRatio,status,...extra})}).catch(()=>{});
}
function run(cmd,args,onLine){
  return new Promise((resolve,reject)=>{
    const p=spawn(cmd,args,{stdio:['ignore','pipe','pipe']}); let err='',buf='';
    p.stdout.on('data',d=>{buf+=d;const lines=buf.split('\n');buf=lines.pop();
      for(const line of lines){try{const j=JSON.parse(line);if(j.phase)void progress(j.phase,j.ratio??lastRatio)}catch{console.log(line)}}});
    p.stderr.on('data',d=>{err+=d;process.stderr.write(d)});
    p.on('error',reject);p.on('close',code=>code===0?resolve():reject(new Error(`${cmd} fallito (${code}): ${err.slice(-800)}`)));
  });
}
async function blobBuffer(pathname){
  const r=await get(pathname,{access:'private'}); if(!r?.stream) throw new Error(`File privato mancante: ${pathname}`);
  return Buffer.from(await new Response(r.stream).arrayBuffer());
}
try{
  await progress('Worker privato avviato',.09);
  const state=JSON.parse((await blobBuffer(`jobs/${jobId}/state.json`)).toString());
  fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify(state));
  const page=await list({prefix:`jobs/${jobId}/input/`,limit:1000});
  const parts=page.blobs.sort((a,b)=>a.pathname.localeCompare(b.pathname));
  if(parts.length!==state.chunks) throw new Error(`Upload incompleto: ${parts.length}/${state.chunks} blocchi`);
  const inputPath=path.join(dir,'input'+path.extname(typeof state.filename === 'string' ? state.filename : '.audio'));
  // Blocchi input in parallelo, ricomposti in ordine.
  const partBuffers=await Promise.all(parts.map(part=>blobBuffer(part.pathname)));
  fs.writeFileSync(inputPath,Buffer.concat(partBuffers));
  // Privacy: input remoto cancellato appena scaricato nel runner privato.
  await del(parts.map(p=>p.url)).catch(()=>{});
  await progress('Demo ricevuta, cancello subito la copia remota di upload',.10);
  await run('ffmpeg',['-y','-v','error','-i',inputPath,'-ar','44100','-ac','2','-c:a','pcm_f32le',path.join(dir,'original.wav')]);
  const separate=state.settings?.production?.separate!==false;
  if(separate){
    const model=process.env.ZENO_MDX_MODEL||path.join(process.cwd(),'models/UVR-MDX-NET-Voc_FT.onnx');
    await run(pythonBin,['online/worker/separate.py',path.join(dir,'original.wav'),model,path.join(dir,'vocals.wav'),path.join(dir,'beat.wav'),'--quality',state.settings?.quality==='rapida'?'rapida':'professional']);
  }
  if(separate && typeof state.lyrics === 'string' && state.lyrics.trim()){
    fs.writeFileSync(path.join(dir,'lyrics.txt'),state.lyrics);
    await run('ffmpeg',['-y','-v','error','-i',path.join(dir,'vocals.wav'),'-ar','16000','-ac','1','-c:a','pcm_s16le',path.join(dir,'vocals16.wav')]);
    const vosk=process.env.ZENO_VOSK_MODEL||path.join(process.cwd(),'models/vosk-model-small-it-0.22');
    await run(pythonBin,['online/worker/align.py',path.join(dir,'vocals16.wav'),vosk,path.join(dir,'lyrics.txt'),path.join(dir,'recognized.json')]);
  }
  await progress('Auto-Tune, Auto Mix e Auto Master',.78);
  await run('npx',['--yes','tsx','online/worker/produce.ts',dir]);
  // Stem solo se servono davvero: export tracce separate O progetto
  // modificabile (editor). Altrimenti solo final+meta: Blob Hobby 1GB.
  // Layer spenti non esistono gia' su disco (produce.ts) e non salgono.
  const prod=state.settings?.production||{};
  const needsStems=prod.exportStems!==false||prod.saveProject!==false;
  const layerOn={doppie:prod.doubles!==false,sporche:prod.sporche!==false,armonie:prod.harmonies!==false};
  const files={final:'final.wav',meta:'meta.json',vocals:'stem-vocals.wav',beat:'stem-beat.wav',doppie:'stem-doppie.wav',sporche:'stem-sporche.wav',armonie:'stem-armonie.wav'};
  // FLAC lossless via ffmpeg (molto piu' piccolo del WAV, stessa qualita'
  // per editor/export). Fallback WAV se ffmpeg fallisce o FLAC non conviene.
  async function toFlac(name){
    const wav=path.join(dir,name),flac=wav.replace(/\.wav$/,'.flac');
    try{
      await run('ffmpeg',['-y','-v','error','-i',wav,'-c:a','flac','-compression_level','5',flac]);
      if(fs.statSync(flac).size<fs.statSync(wav).size)return {file:flac,name:path.basename(flac),contentType:'audio/flac',ext:'flac'};
    }catch(e){console.warn(`FLAC fallito per ${name}, carico WAV`,e.message)}
    return {file:wav,name,contentType:'audio/wav',ext:'wav'};
  }
  const chosen={};
  // FLAC final/stem in parallelo: lossless, stessa qualità, meno attesa.
  await Promise.all(Object.entries(files).map(async([kind,name])=>{
    if(kind!=='meta'&&kind!=='final'&&(!needsStems||layerOn[kind]===false))return;
    if(!fs.existsSync(path.join(dir,name)))return;
    chosen[kind]=kind==='meta'?{file:path.join(dir,name),name,contentType:'application/json',ext:'json'}:await toFlac(name);
  }));
  // L'app legge meta.formats per estensione/tipo di ogni download.
  try{const meta=JSON.parse(fs.readFileSync(path.join(dir,'meta.json'),'utf8'));
    meta.formats=Object.fromEntries(Object.entries(chosen).map(([k,v])=>[k,v.ext]));
    fs.writeFileSync(path.join(dir,'meta.json'),JSON.stringify(meta));}catch{}
  const outputs={};
  // Upload output in parallelo: final e stem pronti insieme.
  await Promise.all(Object.entries(chosen).map(async([kind,c])=>{
    const pathname=`jobs/${jobId}/output/${c.name}`;
    await put(pathname,fs.readFileSync(c.file),{access:'private',allowOverwrite:true,cacheControlMaxAge:0,contentType:c.contentType});
    outputs[kind]=pathname;
  }));
  console.log(`Output caricati: ${Object.entries(chosen).map(([k,c])=>`${k}.${c.ext} ${Math.round(fs.statSync(c.file).size/1024)}KB`).join(', ')}${needsStems?'':' (stem non richiesti: non caricati)'}`);
  await progress('Traccia pronta da scaricare',1,'done',{outputs});
}catch(e){
  await progress('Produzione online interrotta',lastRatio,'error',{error:e.message});
  throw e;
}finally{
  fs.rmSync(dir,{recursive:true,force:true});
}
