import crypto from 'node:crypto';
import { put, get, list, del } from '@vercel/blob';
export const cors=res=>{res.setHeader('access-control-allow-origin','*');res.setHeader('access-control-allow-methods','GET,POST,OPTIONS');res.setHeader('access-control-allow-headers','content-type,x-zeno-worker');res.setHeader('access-control-max-age','86400')};
export const preflight=(req,res)=>{cors(res);if(req.method==='OPTIONS'){res.statusCode=204;res.end();return true}return false};
export const json=(res,status,obj)=>{cors(res);res.statusCode=status;res.setHeader('content-type','application/json');res.setHeader('cache-control','no-store');res.end(JSON.stringify(obj))};
export const readBody=async req=>{const c=[];for await(const x of req)c.push(x);return Buffer.concat(c)};
export const sha256=s=>crypto.createHash('sha256').update(s).digest('hex');
export const hmac=(secret,s)=>crypto.createHmac('sha256',secret).update(s).digest('hex');
export const safeEqual=(a,b)=>{const x=Buffer.from(String(a||'')),y=Buffer.from(String(b||''));return x.length===y.length&&crypto.timingSafeEqual(x,y)};
export function requireWorker(req){
  const secret=process.env.ZENO_WORKER_SECRET||''; const sig=req.headers['x-zeno-worker']||'';
  if(!secret||!safeEqual(sig,hmac(secret,'zeno-worker-v1'))) throw Object.assign(new Error('Worker non autorizzato'),{status:401});
}
// Budget zero, Blob Hobby 1 GB: job max 2h dalla creazione, output max 2h
// da done (vince il tetto che scade prima). FLAC lossless, WAV fallback.
export const JOB_TTL_MS=2*3600*1000;
export const OUTPUT_TTL_MS=2*3600*1000;
export const STORAGE_LIMIT_BYTES=1000*1000*1000;
export const STORAGE_WARN_RATIO=0.75;
export const expiryFor=(createdAt,doneAt)=>Math.min(createdAt+JOB_TTL_MS,(doneAt||createdAt)+OUTPUT_TTL_MS);
export const OUTPUT_BASE={final:'final',meta:'meta',vocals:'stem-vocals',beat:'stem-beat',doppie:'stem-doppie',sporche:'stem-sporche',armonie:'stem-armonie'};
export const outputCandidates=(id,kind)=>kind==='meta'?[`jobs/${id}/output/meta.json`]
  :OUTPUT_BASE[kind]?[`jobs/${id}/output/${OUTPUT_BASE[kind]}.flac`,`jobs/${id}/output/${OUTPUT_BASE[kind]}.wav`]:[];
export const contentTypeFor=path=>path.endsWith('.flac')?'audio/flac':path.endsWith('.json')?'application/json':'audio/wav';
export const extFor=path=>(path.match(/\.(flac|wav|json)$/)||[])[1]||'wav';
export const jobPath=id=>`jobs/${id}/state.json`;
export async function saveState(state){
  await put(jobPath(state.id),JSON.stringify(state),{access:'private',contentType:'application/json',allowOverwrite:true,cacheControlMaxAge:0});
  return state;
}
export async function loadState(id){
  if(!/^[a-f0-9-]{36}$/.test(id)) return null;
  const r=await get(jobPath(id),{access:'private'}).catch(()=>null);
  if(!r?.stream) return null;
  return JSON.parse(await new Response(r.stream).text());
}
// Cancella TUTTO il job (input/output/state), idempotente. state.json per
// ultimo: se si interrompe, l'ack ripetuto ritrova lo stato e riprova.
export async function deleteJob(id){
  if(!/^[a-f0-9-]{36}$/.test(id)) return 0;
  const urls=[];let cursor;
  do{const page=await list({prefix:`jobs/${id}/`,cursor,limit:1000});cursor=page.cursor;
    urls.push(...page.blobs.filter(b=>!b.pathname.endsWith('/state.json')).map(b=>b.url),
      ...page.blobs.filter(b=>b.pathname.endsWith('/state.json')).map(b=>b.url));
  }while(cursor);
  for(let i=0;i<urls.length;i+=100) await del(urls.slice(i,i+100));
  return urls.length;
}
export async function dispatchWorker(jobId){
  const owner=process.env.GITHUB_OWNER,repo=process.env.GITHUB_WORKER_REPO,token=process.env.GITHUB_TOKEN;
  if(!owner||!repo||!token) throw new Error('Backend online non configurato: mancano GitHub worker/token');
  const r=await fetch(`https://api.github.com/repos/${owner}/${repo}/actions/workflows/zeno-worker.yml/dispatches`,{
    method:'POST',headers:{authorization:`Bearer ${token}`,accept:'application/vnd.github+json','content-type':'application/json','x-github-api-version':'2022-11-28'},
    body:JSON.stringify({ref:'main',inputs:{job_id:jobId}})});
  if(!r.ok) throw new Error(`Avvio worker GitHub fallito (${r.status}): ${(await r.text()).slice(0,300)}`);
}
export {put,get,list,del};

export function publicState(s,storageWarning=false){return {id:s.id,status:s.status,ratio:s.ratio,phase:s.phase,error:s.error,updatedAt:s.updatedAt,storageWarning:!!storageWarning,outputs:Object.fromEntries(Object.keys(s.outputs||{}).map(k=>[k,true]))}}
export function markChunk(s,n){const set=new Set(Array.isArray(s.receivedChunks)?s.receivedChunks:[]);set.add(n);s.receivedChunks=[...set].sort((a,b)=>a-b);s.received=s.receivedChunks.length;return s.received}
export function uploadComplete(s){return Array.isArray(s.receivedChunks)&&s.receivedChunks.length>=s.chunks&&s.receivedChunks.every((n,i)=>n===i)}

// --- Cleanup: piano puro testabile. Scaduti (>2h creazione, output >2h da
// done) via interi; input orfani >30m via da soli; senza stato >30m via
// interi. Sopra 75% di 1GB aggressivo: done/error fermi >15m e upload
// abbandonati >30m via interi. Mai running/queued recenti (<2h).
export function planCleanup(jobs,now,totalBytes,excludeJobId){
  const aggressive=totalBytes>=STORAGE_LIMIT_BYTES*STORAGE_WARN_RATIO;
  const deleteUrls=new Set(),deletedJobs=[],reasons={};
  const whole=(job,reason)=>{deletedJobs.push(job.id);reasons[job.id]=reason;for(const b of job.blobs)deleteUrls.add(b.url)};
  for(const job of jobs){
    if(job.id===excludeJobId||!job.blobs.length) continue;
    const s=job.state,times=job.blobs.map(b=>new Date(b.uploadedAt).getTime()).filter(Number.isFinite);
    const created=s?.createdAt||Math.min(...times),updated=s?.updatedAt||Math.max(...times);
    const status=s?.status||'unknown',doneAt=s?.doneAt;
    if(now-created>JOB_TTL_MS||(s?.expiresAt&&now>s.expiresAt)){whole(job,'scaduto-2h');continue}
    if(status==='done'&&doneAt&&now-doneAt>OUTPUT_TTL_MS){whole(job,'output-scaduto-2h');continue}
    if(!s&&now-Math.max(...times)>30*60*1000){whole(job,'orfano-senza-stato');continue}
    if(aggressive&&(status==='done'||status==='error')&&now-updated>15*60*1000){whole(job,'aggressivo-terminale-15m');continue}
    if(aggressive&&status==='upload'&&now-updated>30*60*1000){whole(job,'aggressivo-upload-abbandonato-30m');continue}
    for(const b of job.blobs){
      const age=now-new Date(b.uploadedAt).getTime();
      if(b.pathname.includes('/input/')&&status!=='upload'&&age>30*60*1000)deleteUrls.add(b.url);
      if(b.pathname.includes('/output/')&&age>OUTPUT_TTL_MS)deleteUrls.add(b.url);
    }
  }
  return {deleteUrls:[...deleteUrls],deletedJobs,reasons,aggressive};
}
let snapshot={at:0,totalBytes:0,percent:0,storageWarning:false};
export const storageWarning=()=>snapshot.storageWarning;
export async function runCleanup({now=Date.now(),excludeJobId,maxPages=Infinity}={}){
  const blobs=[];let cursor,pages=0;
  do{const page=await list({prefix:'jobs/',cursor,limit:1000});cursor=page.cursor;pages++;
    blobs.push(...page.blobs)}while(cursor&&pages<maxPages);
  const totalBytes=blobs.reduce((a,b)=>a+(b.size||0),0);
  const byJob=new Map();
  for(const b of blobs){const id=b.pathname.split('/')[1];if(!id)continue;
    if(!byJob.has(id))byJob.set(id,{id,state:null,blobs:[]});byJob.get(id).blobs.push(b)}
  const jobs=[...byJob.values()];
  for(let i=0;i<jobs.length;i+=10)
    await Promise.all(jobs.slice(i,i+10).map(async j=>{if(j.id!==excludeJobId)j.state=await loadState(j.id).catch(()=>null)}));
  const plan=planCleanup(jobs,now,totalBytes,excludeJobId);
  const sizeByUrl=new Map(blobs.map(b=>[b.url,b.size||0]));
  for(let i=0;i<plan.deleteUrls.length;i+=100) await del(plan.deleteUrls.slice(i,i+100));
  const freedBytes=plan.deleteUrls.reduce((a,u)=>a+(sizeByUrl.get(u)||0),0);
  const remainingBytes=Math.max(0,totalBytes-freedBytes);
  const percent=Math.round(remainingBytes/STORAGE_LIMIT_BYTES*1000)/10;
  const warn=remainingBytes>=STORAGE_LIMIT_BYTES*STORAGE_WARN_RATIO;
  snapshot={at:now,totalBytes:remainingBytes,percent,storageWarning:warn};
  const summary={deleted:plan.deleteUrls.length,deletedJobs:plan.deletedJobs.length,freedBytes,
    totalBytes,remainingBytes,limitBytes:STORAGE_LIMIT_BYTES,percent,storageWarning:warn,aggressive:plan.aggressive};
  if(warn||plan.aggressive)console.warn(`[zeno-cleanup] Blob ${percent}% di 1GB (${remainingBytes} byte), aggressivo=${plan.aggressive}, cancellati ${summary.deleted} file/${summary.deletedJobs} job`);
  return summary;
}
// Cron Hobby = max giornaliero: pulizia vera opportunistica a ogni
// create/start/status/download, throttle 5 min/istanza, mai sul job
// corrente, mai rompere la richiesta ospite.
let lastOpportunistic=0;
export async function opportunisticCleanup(excludeJobId){
  const now=Date.now();
  if(now-lastOpportunistic<5*60*1000)return null;
  lastOpportunistic=now;
  try{return await runCleanup({now,excludeJobId,maxPages:5})}catch(e){console.warn('[zeno-cleanup] opportunistico fallito',e?.message);return null}
}
