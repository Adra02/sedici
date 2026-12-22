import type { RemixSettings } from './separation';
export type OnlineState = { id:string; status:string; ratio:number; phase:string; error?:string; outputs?:Record<string,boolean>; updatedAt:number };
const API_URL='https://zeno-online.vercel.app';
const JOB_KEY='zeno-online-job-v1';
export const onlineConfigured=()=>true;
const sleep=(ms:number,signal?:AbortSignal)=>new Promise<void>((resolve,reject)=>{const t=setTimeout(resolve,ms);signal?.addEventListener('abort',()=>{clearTimeout(t);reject(new DOMException('Produzione annullata','AbortError'))},{once:true})});
async function api(path:string,init:RequestInit={},retries=4){
  let last:any;
  for(let attempt=0;attempt<=retries;attempt++){
    const ctrl=new AbortController(); const timer=setTimeout(()=>ctrl.abort(),45000);
    const onAbort=()=>ctrl.abort(); init.signal?.addEventListener('abort',onAbort,{once:true});
    try{
      const r=await fetch(API_URL+path,{...init,signal:ctrl.signal});
      if(!r.ok){let msg=`Server ZENO non disponibile (${r.status})`;try{msg=(await r.json()).error||msg}catch{};const e=new Error(msg);if(r.status<500&&r.status!==409)throw e;last=e}
      else return r;
    }catch(e:any){
      if(init.signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
      last=e?.name==='AbortError'?new Error('Connessione al server ZENO troppo lenta: riprovo automaticamente'):e;
      if(!/Failed to fetch|NetworkError|Load failed|troppo lenta|Server ZENO non disponibile/i.test(String(last?.message||last)))throw last;
    }finally{clearTimeout(timer);init.signal?.removeEventListener('abort',onAbort)}
    if(attempt<retries)await sleep(1500*(attempt+1),init.signal as AbortSignal|undefined);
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
    const created=await (await api('/api/jobs',{method:'POST',signal,headers:{'content-type':'application/json'},body:JSON.stringify({filename:file.name,size:file.size,settings,lyrics,keyText})})).json();
    jobId=created.jobId;onJobId?.(jobId);try{localStorage.setItem(JOB_KEY,JSON.stringify({fp,jobId,at:Date.now()}))}catch{}
    const chunkBytes=created.chunkBytes as number;
    for(let n=0;n<created.chunks;n++){
      if(signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
      const part=file.slice(n*chunkBytes,Math.min(file.size,(n+1)*chunkBytes));
      await api(`/api/jobs/${jobId}?action=chunk&n=${n}`,{method:'POST',signal,body:part});
      onProgress(.08*(n+1)/created.chunks,`Carico la demo online · blocco ${n+1}/${created.chunks}`);
    }
    for(let attempt=0;;attempt++){
      try{await api(`/api/jobs/${jobId}?action=start`,{method:'POST',signal});break}
      catch(e:any){if(attempt>=10||!/Upload incompleto/i.test(String(e?.message||e)))throw e;onProgress(.085,'Server: confermo i blocchi caricati');await sleep(3000,signal)}
    }
  }
  onProgress(.09,'In coda sul server gratuito: puoi uscire da ZENO');
  let lastUpdate=Date.now(),lastPhase='';
  while(true){
    if(signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
    await sleep(3000,signal);
    let state:OnlineState;
    try{state=await (await api(`/api/jobs/${jobId}`,{signal})).json()}catch(e:any){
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
  return (await api(`/api/jobs/${jobId}?action=download&kind=${encodeURIComponent(kind)}`,{signal})).blob();
}
