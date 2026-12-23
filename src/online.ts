import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import type { RemixSettings } from './separation';
import { getOnlineWatchState, stopOnlineWatch, watchOnlineJob, type BackgroundTarget } from './background';
export type OnlineState = { id:string; status:string; ratio:number; phase:string; error?:string; outputs?:Record<string,boolean>; updatedAt:number; storageWarning?:boolean };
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
export async function produceOnline(args:{file:File;settings:RemixSettings;lyrics:string;keyText:string;signal?:AbortSignal;onProgress:(ratio:number,phase:string)=>void;onJobId?:(id:string)=>void;title?:string;target?:BackgroundTarget}){
  let seenJobId='';
  try{
    return await produceOnlineInner({...args,onJobId:id=>{seenJobId=id;args.onJobId?.(id)}});
  }catch(e:any){
    // Annulla esplicito: via anche il watcher nativo, niente notifiche dopo.
    // Altri errori JS (rete/upload) NON lo rimuovono: il lavoro sul server
    // può finire lo stesso e il watcher deve avvisare in background.
    if(e?.name==='AbortError'&&seenJobId)await stopOnlineWatch(seenJobId).catch(()=>{});
    throw e;
  }
}
async function produceOnlineInner(args:{file:File;settings:RemixSettings;lyrics:string;keyText:string;signal?:AbortSignal;onProgress:(ratio:number,phase:string)=>void;onJobId?:(id:string)=>void;title?:string;target?:BackgroundTarget}){
  const {file,settings,lyrics,keyText,signal,onProgress,onJobId}=args; const fp=fingerprint(file,settings,lyrics,keyText);
  // Appena esiste un jobId, watcher nativo nel foreground service: Android
  // sospende la WebView in background e il controllo JS qui sotto si ferma,
  // quello nativo no. URL di stato interno, mai mostrato in UI; titolo e
  // target servono alla notifica pronta e alla sua apertura.
  const registerWatcher=async(id:string)=>{
    const title=args.title||file.name.replace(/\.[^.]+$/,'');
    await watchOnlineJob({jobId:id,statusUrl:`${API_URL}/api/jobs/${encodeURIComponent(id)}`,title,target:args.target??{tab:'remix'}}).catch(()=>{});
  };
  let jobId=''; try{const saved=JSON.parse(localStorage.getItem(JOB_KEY)||'{}');if(saved.fp===fp&&saved.jobId)jobId=saved.jobId}catch{}
  if(jobId){onJobId?.(jobId);await registerWatcher(jobId);onProgress(.09,'Riprendo la produzione online già avviata');}
  else{
    onProgress(.01,'Preparo il lavoro online privato');
    const created=await api('/api/jobs',{method:'POST',signal,headers:{'content-type':'application/json'},json:{filename:file.name,size:file.size,settings,lyrics,keyText}});
    jobId=created.jobId;onJobId?.(jobId);try{localStorage.setItem(JOB_KEY,JSON.stringify({fp,jobId,at:Date.now()}))}catch{}
    await registerWatcher(jobId);
    const chunkBytes=created.chunkBytes as number;
    // Upload blocchi in parallelo (3 alla volta): stessa demo, meno attesa.
    // Il server verifica i blocchi veri allo start, niente blocchi persi.
    let received=0;
    for(let round=0;round<12&&received<created.chunks;round++){
      const missing=Array.from({length:created.chunks},(_,n)=>n);
      let cursor=0;
      await Promise.all(Array.from({length:Math.min(3,missing.length)},async()=>{
        while(cursor<missing.length){
          if(signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
          const n=missing[cursor++];
          const part=file.slice(n*chunkBytes,Math.min(file.size,(n+1)*chunkBytes));
          await api(`/api/jobs/${jobId}?action=chunk&n=${n}`,{method:'POST',signal,headers:{'content-type':'application/octet-stream'},blob:part});
          received++;
          onProgress(.08*Math.min(1,received/created.chunks),`Carico la demo online · blocco ${Math.min(created.chunks,received)}/${created.chunks}`);
        }
      }));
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
    // Stato già noto al watcher nativo (es. finito mentre ZENO era in
    // background): si scarica subito, senza aspettare un altro giro.
    const nativeState=await getOnlineWatchState(jobId).catch(()=>undefined);
    if(nativeState?.found&&nativeState.jobId===jobId){
      if(nativeState.status==='done'&&nativeState.outputs?.final&&nativeState.outputs?.meta){
        try{localStorage.removeItem(JOB_KEY)}catch{}
        onProgress(1,nativeState.phase||'Traccia pronta da scaricare');
        return {jobId,state:{id:jobId,status:'done',ratio:1,phase:nativeState.phase||'Traccia pronta da scaricare',outputs:nativeState.outputs,updatedAt:nativeState.updatedAt||Date.now()} as OnlineState};
      }
      if(nativeState.status==='error'&&nativeState.errorKind!=='timeout'){
        try{localStorage.removeItem(JOB_KEY)}catch{}
        throw new Error(nativeState.error||'Produzione online fallita');
      }
    }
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
const DOWNLOAD_ERROR='Non riesco a scaricare la traccia pronta. Controlla internet e riprova: la produzione resta salvata sul server per 2 ore.';
async function ensureCacheDir(path:string){
  try{await Filesystem.mkdir({path,directory:Directory.Cache,recursive:true})}
  catch(e:any){
    // Se un altro download l'ha appena creata, mkdir può segnalare "esiste già".
    try{const info=await Filesystem.stat({path,directory:Directory.Cache});if(info.type==='directory')return}catch{}
    throw e;
  }
}
function base64ToBlob(data:string,type:string){
  const clean=data.includes(',')?data.slice(data.indexOf(',')+1):data;
  const binary=atob(clean);const parts:Uint8Array[]=[];
  for(let i=0;i<binary.length;i+=32768){
    const slice=binary.slice(i,i+32768);const bytes=new Uint8Array(slice.length);
    for(let j=0;j<slice.length;j++)bytes[j]=slice.charCodeAt(j);
    parts.push(bytes);
  }
  return new Blob(parts as BlobPart[],{type});
}
function httpDataToBlob(data:any,type:string):Blob{
  if(data instanceof Blob)return data;
  if(data instanceof ArrayBuffer)return new Blob([data],{type});
  if(ArrayBuffer.isView(data))return new Blob([data as BlobPart],{type});
  if(typeof data==='string')return base64ToBlob(data,type);
  if(data&&typeof data==='object'&&typeof data.data==='string')return base64ToBlob(data.data,type);
  throw new Error('Risposta download non valida');
}
const typeForExt=(ext:string)=>ext==='meta'||ext==='json'?'application/json':ext==='flac'?'audio/flac':'audio/wav';
async function downloadNativeFallback(path:string,kind:string,ext:string){
  const type=typeForExt(kind==='meta'?'json':ext);
  const r=await CapacitorHttp.request({url:API_URL+path,method:'GET',responseType:'blob',connectTimeout:30000,readTimeout:180000});
  if(r.status<200||r.status>=300)throw new Error(`Download non riuscito (${r.status})`);
  const blob=httpDataToBlob(r.data,type);
  if(!blob.size)throw new Error('File scaricato vuoto');
  return blob;
}
// Ack finale: SOLO dopo aver scaricato e decodificato tutti i file.
// Il server cancella subito l'intero job. Idempotente, retry brevi,
// non blocca mai il risultato gia' sul telefono (cleanup 2h di riserva).
export async function ackOnlineDownload(jobId:string):Promise<boolean>{
  try{await api(`/api/jobs/${jobId}?action=ack-download`,{method:'POST'},2);return true}
  catch{return false}
}
export async function downloadOnline(jobId:string,kind:string,signal?:AbortSignal,ext='wav'){
  const path=`/api/jobs/${jobId}?action=download&kind=${encodeURIComponent(kind)}`;
  if(!transportOverride&&Capacitor.isNativePlatform()){
    // Download nativo su file cache: WAV grandi non passano come base64 in RAM.
    // La cartella va creata prima: su alcuni Android recursive:true da solo
    // non basta e downloadFile fallisce con ENOENT (regressione 2.2.9).
    for(let attempt=0;attempt<=4;attempt++){
      if(signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
      try{
        await ensureCacheDir('zeno-online');
        const file=`zeno-online/${jobId}-${kind}.${kind==='meta'?'json':ext}`;
        const got=await Filesystem.downloadFile({url:API_URL+path,path:file,directory:Directory.Cache,recursive:true,connectTimeout:30000,readTimeout:180000});
        const info=await Filesystem.stat({path:file,directory:Directory.Cache});
        if(info.type!=='file'||!info.size)throw new Error('File scaricato vuoto');
        const uri=got.path||(await Filesystem.getUri({path:file,directory:Directory.Cache})).uri;
        const r=await fetch(Capacitor.convertFileSrc(uri),{signal});
        if(!r.ok)throw new Error(`Download non riuscito (${r.status})`);
        const blob=await r.blob();
        if(!blob.size||blob.size!==info.size)throw new Error('File scaricato incompleto');
        return new Blob([blob],{type:typeForExt(kind==='meta'?'json':ext)});
      }catch(e:any){
        if(signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
        if(attempt<4)await sleep(1500*(attempt+1),signal);
      }
    }
    // Ultimo ripiego: HTTP nativo in base64, sempre fuori dalla WebView.
    for(let attempt=0;attempt<=2;attempt++){
      if(signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
      try{return await downloadNativeFallback(path,kind,ext)}
      catch(e:any){
        if(signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
        if(attempt<2)await sleep(1500*(attempt+1),signal);
      }
    }
    throw new Error(DOWNLOAD_ERROR);
  }
  for(let attempt=0;attempt<=4;attempt++){
    try{
      const r=await fetch(API_URL+path,{signal});
      if(r.ok){const blob=await r.blob();if(!blob.size)throw new Error('File scaricato vuoto');return new Blob([blob],{type:typeForExt(kind==='meta'?'json':ext)})}
      if(r.status<500)throw new Error(DOWNLOAD_ERROR);
    }catch(e:any){
      if(signal?.aborted)throw new DOMException('Produzione annullata','AbortError');
      if(e?.message===DOWNLOAD_ERROR)throw e;
    }
    if(attempt<4)await sleep(1500*(attempt+1),signal);
  }
  throw new Error(DOWNLOAD_ERROR);
}

/** Download final/stem in parallelo (max 3): FLAC lossless, stessa qualità. */
export async function downloadManyOnline(
  jobId:string, kinds:string[], formats:Record<string,string>, signal?:AbortSignal,
  onDone?:(done:number,total:number,kind:string)=>void,
):Promise<Record<string,Blob>>{
  const blobs:Record<string,Blob>={}; let cursor=0,done=0;
  await Promise.all(Array.from({length:Math.min(3,kinds.length)},async()=>{
    while(cursor<kinds.length){
      const kind=kinds[cursor++];
      blobs[kind]=await downloadOnline(jobId,kind,signal,formats[kind]??'wav');
      onDone?.(++done,kinds.length,kind);
    }
  }));
  return blobs;
}
