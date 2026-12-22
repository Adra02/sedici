import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import type { RemixSettings } from './separation';
export type OnlineState = { id:string; status:string; ratio:number; phase:string; error?:string; outputs?:Record<string,boolean>; updatedAt:number };
const API_URL='https://zeno-online.vercel.app';
const JOB_KEY='zeno-online-job-v1';
export const onlineConfigured=()=>true;
const sleep=(ms:number,signal?:AbortSignal)=>new Promise<void>((resolve,reject)=>{const t=setTimeout(resolve,ms);signal?.addEventListener('abort',()=>{clearTimeout(t);reject(new DOMException('Produzione annullata','AbortError'))},{once:true})});
type TransportResponse={status:number;data:any};
type Transport=(path:string,init:{method:string;headers?:Record<string,string>;json?:unknown;blob?:Blob;signal?:AbortSignal})=>Promise<TransportResponse>;
const blobBase64=(blob:Blob)=>new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]||'');r.onerror=()=>reject(r.error);r.readAsDataURL(blob)});
// Android: HTTP nativo Capacitor, fuori dalla WebView: niente CORS/preflight
// e niente dipendenza dal fetch WebView che dava "Failed to fetch".
const nativeTransport:Transport=async(path,init)=>{
  if(init.signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
  const data=init.blob?await blobBase64(init.blob):init.json;
  const r=await CapacitorHttp.request({url:API_URL+path,method:init.method,headers:init.headers,data,
    dataType:init.blob?'file':undefined,responseType:'json',connectTimeout:30000,readTimeout:120000});
  return {status:r.status,data:r.data};
};
const webTransport:Transport=async(path,init)=>{
  const ctrl=new AbortController();const timer=setTimeout(()=>ctrl.abort(),120000);
  const onAbort=()=>ctrl.abort();init.signal?.addEventListener('abort',onAbort,{once:true});
  try{
    const r=await fetch(API_URL+path,{method:init.method,headers:init.headers,signal:ctrl.signal,
      body:init.blob??(init.json===undefined?undefined:JSON.stringify(init.json))});
    let data:any=null;try{data=await r.json()}catch{}
    return {status:r.status,data};
  }finally{clearTimeout(timer);init.signal?.removeEventListener('abort',onAbort)}
};
let transportOverride:Transport|null=null;
export const __setOnlineTransportForTests=(t:Transport|null)=>{transportOverride=t};
const transport=()=>transportOverride??(Capacitor.isNativePlatform()?nativeTransport:webTransport);
async function api(path:string,init:{method:string;headers?:Record<string,string>;json?:unknown;blob?:Blob;signal?:AbortSignal},retries=4){
  let last:any;
  for(let attempt=0;attempt<=retries;attempt++){
    try{
      const r=await transport()(path,init);
      if(r.status>=200&&r.status<300)return r.data;
      const e=new Error(r.data?.error||`Server ZENO non disponibile (${r.status})`);
      if(r.status<500&&r.status!==409)throw e;
      last=e;
    }catch(e:any){
      if(init.signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
      last=e?.name==='AbortError'?new Error('Connessione al server ZENO troppo lenta: riprovo automaticamente'):e;
      if(!/Failed to fetch|NetworkError|Load failed|Unable to resolve host|timeout|timed out|connection|troppo lenta|Server ZENO non disponibile/i.test(String(last?.message||last)))throw last;
    }
    if(attempt<retries)await sleep(1500*(attempt+1),init.signal);
  }
  throw new Error('Non riesco a collegarmi al server ZENO. Controlla internet e riprova: la demo è rimasta sul telefono.');
}
function fingerprint(file:File,settings:RemixSettings,lyrics:string,keyText:string){return [file.name,file.size,file.lastModified,JSON.stringify(settings),lyrics,keyText].join('|')}
export async function produceOnline(args:{file:File;settings:RemixSettings;lyrics:string;keyText:string;signal?:AbortSignal;onProgress:(ratio:number,phase:string)=>void;onJobId?:(id:string)=>void}){
  const {file,settings,lyrics,keyText,signal,onProgress,onJobId}=args; const fp=fingerprint(file,settings,lyrics,keyText);
  let jobId=''; try{const saved=JSON.parse(localStorage.getItem(JOB_KEY)||'{}');if(saved.fp===fp&&saved.jobId)jobId=saved.jobId}catch{}
  if(jobId){onJobId?.(jobId);onProgress(.09,'Riprendo la produzione online già avviata');}
  else{
    onProgress(.01,'Preparo il lavoro online privato');
    const created=await api('/api/jobs',{method:'POST',signal,headers:{'content-type':'application/json'},json:{filename:file.name,size:file.size,settings,lyrics,keyText}});
    jobId=created.jobId;onJobId?.(jobId);try{localStorage.setItem(JOB_KEY,JSON.stringify({fp,jobId,at:Date.now()}))}catch{}
    const chunkBytes=created.chunkBytes as number;
    let received=0;
    for(let round=0;round<12&&received<created.chunks;round++){
      for(let n=0;n<created.chunks;n++){
        if(signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
        const part=file.slice(n*chunkBytes,Math.min(file.size,(n+1)*chunkBytes));
        const ack=await api(`/api/jobs/${jobId}?action=chunk&n=${n}`,{method:'POST',signal,headers:{'content-type':'application/octet-stream'},blob:part});
        received=Math.max(received,Number(ack?.received??(n+1)));
        onProgress(.08*Math.min(1,received/created.chunks),`Carico la demo online · blocco ${Math.min(created.chunks,received||n+1)}/${created.chunks}`);
        if(received>=created.chunks)break;
      }
      if(received<created.chunks)await sleep(3000,signal);
    }
    for(let attempt=0;;attempt++){
      try{await api(`/api/jobs/${jobId}?action=start`,{method:'POST',signal});break}
      catch(e:any){if(attempt>=40||!/Upload incompleto/i.test(String(e?.message||e)))throw e;onProgress(.085,'Server: confermo i blocchi caricati');await sleep(5000,signal)}
    }
  }
  onProgress(.09,'In coda sul server gratuito: puoi uscire da ZENO');
  let lastUpdate=Date.now(),lastPhase='';
  while(true){
    if(signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
    await sleep(3000,signal);
    let state:OnlineState;
    try{state=await api(`/api/jobs/${jobId}`,{method:'GET',signal})}catch(e:any){
      if(/non trovato|scaduto/i.test(String(e?.message||e))){try{localStorage.removeItem(JOB_KEY)}catch{};throw new Error('Il lavoro online è scaduto: premi di nuovo Produci tutto.')}
      throw e;
    }
    if(state.phase!==lastPhase||state.updatedAt>lastUpdate){lastPhase=state.phase;lastUpdate=state.updatedAt}
    const silent=Math.round((Date.now()-lastUpdate)/1000);
    onProgress(state.ratio,silent>45?`${state.phase} · server al lavoro da ${silent}s senza aggiornamento, non ripartire`:state.phase);
    if(state.status==='error'){try{localStorage.removeItem(JOB_KEY)}catch{};throw new Error(state.error||'Produzione online fallita')}
    if(state.status==='done'){try{localStorage.removeItem(JOB_KEY)}catch{};return {jobId,state}}
  }
}
export async function downloadOnline(jobId:string,kind:string,signal?:AbortSignal){
  const path=`/api/jobs/${jobId}?action=download&kind=${encodeURIComponent(kind)}`;
  if(!transportOverride&&Capacitor.isNativePlatform()){
    // Download nativo su file cache: WAV grandi non passano come base64 in RAM.
    let last:any;
    for(let attempt=0;attempt<=4;attempt++){
      if(signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
      try{
        const file=`zeno-online/${jobId}-${kind}.${kind==='meta'?'json':'wav'}`;
        const got=await Filesystem.downloadFile({url:API_URL+path,path:file,directory:Directory.Cache,recursive:true,connectTimeout:30000,readTimeout:180000});
        const uri=got.path||(await Filesystem.getUri({path:file,directory:Directory.Cache})).uri;
        const r=await fetch(Capacitor.convertFileSrc(uri),{signal});
        if(!r.ok)throw new Error(`Download ZENO non riuscito (${r.status})`);
        return await r.blob();
      }catch(e:any){
        if(signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
        last=e;if(attempt<4)await sleep(1500*(attempt+1),signal);
      }
    }
    throw new Error(`Non riesco a scaricare la traccia pronta: ${last?.message||last}`);
  }
  let last:any;
  for(let attempt=0;attempt<=4;attempt++){
    try{
      const r=await fetch(API_URL+path,{signal});
      if(r.ok)return await r.blob();
      let msg=`Download ZENO non riuscito (${r.status})`;try{msg=(await r.json()).error||msg}catch{}
      if(r.status<500)throw new Error(msg);last=new Error(msg);
    }catch(e:any){if(signal?.aborted)throw new DOMException('Produzione annullata','AbortError');last=e}
    if(attempt<4)await sleep(1500*(attempt+1),signal);
  }
  throw new Error(`Non riesco a scaricare la traccia pronta: ${last?.message||last}`);
}
