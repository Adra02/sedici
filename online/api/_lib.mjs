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
export async function dispatchWorker(jobId){
  const owner=process.env.GITHUB_OWNER,repo=process.env.GITHUB_WORKER_REPO,token=process.env.GITHUB_TOKEN;
  if(!owner||!repo||!token) throw new Error('Backend online non configurato: mancano GitHub worker/token');
  const r=await fetch(`https://api.github.com/repos/${owner}/${repo}/actions/workflows/zeno-worker.yml/dispatches`,{
    method:'POST',headers:{authorization:`Bearer ${token}`,accept:'application/vnd.github+json','content-type':'application/json','x-github-api-version':'2022-11-28'},
    body:JSON.stringify({ref:'main',inputs:{job_id:jobId}})});
  if(!r.ok) throw new Error(`Avvio worker GitHub fallito (${r.status}): ${(await r.text()).slice(0,300)}`);
}
export {put,get,list,del};

export function publicState(s){return {id:s.id,status:s.status,ratio:s.ratio,phase:s.phase,error:s.error,updatedAt:s.updatedAt,outputs:Object.fromEntries(Object.keys(s.outputs||{}).map(k=>[k,true]))}}
export function markChunk(s,n){const set=new Set(Array.isArray(s.receivedChunks)?s.receivedChunks:[]);set.add(n);s.receivedChunks=[...set].sort((a,b)=>a-b);s.received=s.receivedChunks.length;return s.received}
export function uploadComplete(s){return Array.isArray(s.receivedChunks)&&s.receivedChunks.length>=s.chunks&&s.receivedChunks.every((n,i)=>n===i)}
