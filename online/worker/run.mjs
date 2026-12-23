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
  const out=fs.createWriteStream(inputPath);
  for(const part of parts){out.write(await blobBuffer(part.pathname));}
  await new Promise(r=>out.end(r));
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
  await progress('Creo doppie, sporche, armonie, Auto-Tune, mix e master',.78);
  await run('npx',['--yes','tsx','online/worker/produce.ts',dir]);
  const outputs={};
  const files={final:'final.wav',meta:'meta.json',vocals:'stem-vocals.wav',beat:'stem-beat.wav',doppie:'stem-doppie.wav',sporche:'stem-sporche.wav',armonie:'stem-armonie.wav'};
  for(const [kind,name] of Object.entries(files)){
    const file=path.join(dir,name); if(!fs.existsSync(file)) continue;
    const pathname=`jobs/${jobId}/output/${name}`;
    await put(pathname,fs.readFileSync(file),{access:'private',allowOverwrite:true,cacheControlMaxAge:0,contentType:kind==='meta'?'application/json':'audio/wav'});
    outputs[kind]=pathname;
  }
  await progress('Traccia pronta da scaricare',1,'done',{outputs});
}catch(e){
  await progress('Produzione online interrotta',lastRatio,'error',{error:e.message});
  throw e;
}finally{
  fs.rmSync(dir,{recursive:true,force:true});
}
