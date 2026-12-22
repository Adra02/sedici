import crypto from 'node:crypto';
import { put, get, list, del } from '@vercel/blob';
export const json=(res,status,obj)=>{res.statusCode=status;res.setHeader('content-type','application/json');res.setHeader('cache-control','no-store');res.end(JSON.stringify(obj))};
export const readBody=async req=>{const c=[];for await(const x of req)c.push(x);return Buffer.concat(c)};
export const sha256=s=>crypto.createHash('sha256').update(s).digest('hex');
export const hmac=(secret,s)=>crypto.createHmac('sha256',secret).update(s).digest('hex');
export const safeEqual=(a,b)=>{const x=Buffer.from(String(a||'')),y=Buffer.from(String(b||''));return x.length===y.length&&crypto.timingSafeEqual(x,y)};
export function requirePin(req){
  const pin=req.headers['x-zeno-pin']||''; const expected=process.env.ZENO_PIN_HASH||'';
  if(!expected||!safeEqual(sha256(pin),expected)) throw Object.assign(new Error('PIN ZENO non valido'),{status:401});
}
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
