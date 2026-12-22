import type { RemixSettings } from './separation';
export type OnlineConfig = { apiUrl: string; pin: string };
export type OnlineState = { id:string; status:string; ratio:number; phase:string; error?:string; outputs?:Record<string,string>; updatedAt:number };
const KEY='zeno-online-config';
export function loadOnlineConfig(): OnlineConfig {
  try { const v=JSON.parse(localStorage.getItem(KEY)||'{}'); return {apiUrl:String(v.apiUrl||(import.meta as any).env?.VITE_ZENO_API_URL||'https://zeno-online.vercel.app').replace(/\/$/,''),pin:String(v.pin||'')}; }
  catch { return {apiUrl:String((import.meta as any).env?.VITE_ZENO_API_URL||'https://zeno-online.vercel.app').replace(/\/$/,''),pin:''}; }
}
export function saveOnlineConfig(c:OnlineConfig){ localStorage.setItem(KEY,JSON.stringify({apiUrl:c.apiUrl.replace(/\/$/,''),pin:c.pin})); }
export const onlineConfigured=(c:OnlineConfig)=>/^https:\/\//.test(c.apiUrl)&&c.pin.length>=4;
async function api(c:OnlineConfig,path:string,init:RequestInit={}){
  const r=await fetch(c.apiUrl+path,{...init,headers:{'x-zeno-pin':c.pin,...(init.headers||{})}});
  if(!r.ok){let msg=`Server ZENO ${r.status}`;try{msg=(await r.json()).error||msg}catch{}throw new Error(msg)}
  return r;
}
export async function produceOnline(args:{config:OnlineConfig;file:File;settings:RemixSettings;lyrics:string;keyText:string;signal?:AbortSignal;onProgress:(ratio:number,phase:string)=>void}){
  const {config:c,file,settings,lyrics,keyText,signal,onProgress}=args;
  if(!onlineConfigured(c)) throw new Error('Produzione online non configurata: inserisci indirizzo server ZENO e PIN personale, oppure usa il fallback locale.');
  onProgress(.01,'Preparo il lavoro online privato');
  const created=await (await api(c,'/api/jobs',{method:'POST',signal,headers:{'content-type':'application/json'},body:JSON.stringify({filename:file.name,size:file.size,settings,lyrics,keyText})})).json();
  const chunkBytes=created.chunkBytes as number;
  for(let n=0;n<created.chunks;n++){
    if(signal?.aborted) throw new DOMException('Produzione annullata','AbortError');
    const part=file.slice(n*chunkBytes,Math.min(file.size,(n+1)*chunkBytes));
    await api(c,`/api/jobs/${created.jobId}?action=chunk&n=${n}`,{method:'POST',signal,body:part});
    onProgress(.08*(n+1)/created.chunks,`Carico la demo online · blocco ${n+1}/${created.chunks}`);
  }
  for(let attempt=0;;attempt++){
    try{ await api(c,`/api/jobs/${created.jobId}?action=start`,{method:'POST',signal}); break; }
    catch(e:any){ if(attempt>=10||!/Upload incompleto/i.test(String(e?.message||e))) throw e; onProgress(.085,'Server: confermo i blocchi caricati'); await new Promise(r=>setTimeout(r,3000)); }
  }
  onProgress(.09,'In coda sul server gratuito: puoi uscire da ZENO');
  let lastUpdate=Date.now(),lastPhase='';
  while(true){
    if(signal?.aborted) throw new DOMException('Produzione annullata','AbortError');
    await new Promise(r=>setTimeout(r,3000));
    const state=await (await api(c,`/api/jobs/${created.jobId}`,{signal})).json() as OnlineState;
    if(state.phase!==lastPhase||state.updatedAt>lastUpdate){lastPhase=state.phase;lastUpdate=state.updatedAt}
    const silent=Math.round((Date.now()-lastUpdate)/1000);
    onProgress(state.ratio,silent>45?`${state.phase} · server al lavoro da ${silent}s senza aggiornamento, non ripartire`:state.phase);
    if(state.status==='error') throw new Error(state.error||'Produzione online fallita');
    if(state.status==='done') return {jobId:created.jobId,state};
  }
}
export async function downloadOnline(c:OnlineConfig,jobId:string,kind:string,signal?:AbortSignal){
  return (await api(c,`/api/jobs/${jobId}?action=download&kind=${encodeURIComponent(kind)}`,{signal})).blob();
}
