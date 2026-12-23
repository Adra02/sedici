import {json,cors,preflight,readBody,publicState,markChunk,uploadComplete,loadState,saveState,dispatchWorker,put,get,list,deleteJob,opportunisticCleanup,storageWarning,OUTPUT_BASE,outputCandidates,contentTypeFor,extFor,expiryFor} from '../_lib.mjs';
export default async function handler(req,res){
 try{
  if(preflight(req,res)) return;
  const id=req.query.id; const action=req.query.action||'';
  // Ack download: l'app lo manda SOLO dopo aver scaricato e decodificato
  // tutti i file. Cancella subito l'intero job; idempotente (job gia'
  // cancellato/scaduto = ok), ma mai su un job non ancora done.
  if(req.method==='POST'&&action==='ack-download'){
    const st=await loadState(id).catch(()=>null);
    if(st&&st.status!=='done') return json(res,409,{error:'Lavoro non ancora pronto'});
    const deleted=await deleteJob(id);
    return json(res,200,{ok:true,deleted});
  }
  const state=await loadState(id);
  if(!state) return json(res,404,{error:'Lavoro non trovato o scaduto'});
  if(state.expiresAt&&state.expiresAt<Date.now()){await deleteJob(id).catch(()=>{});return json(res,404,{error:'Lavoro non trovato o scaduto'})}
  if(req.method==='GET'&&!action){
    if(state.status!=='done'){
      const page=await list({prefix:`jobs/${id}/output/`,limit:100}).catch(()=>({blobs:[]}));
      const byName=new Map(page.blobs.map(b=>[b.pathname,b]));
      const found={};for(const kind of Object.keys(OUTPUT_BASE)){const hit=outputCandidates(id,kind).find(x=>byName.has(x));if(hit)found[kind]=hit}
      if(found.final&&found.meta){
        state.outputs=found;
        state.status='done';state.ratio=1;state.phase='Traccia pronta da scaricare';state.updatedAt=Date.now();
        state.doneAt=state.doneAt||new Date(byName.get(found.final).uploadedAt).getTime()||Date.now();
        state.expiresAt=expiryFor(state.createdAt||state.doneAt,state.doneAt);
        state.lyrics='';state.keyText='';
        await saveState(state).catch(()=>{});
      }
    }
    await opportunisticCleanup(id);
    return json(res,200,publicState(state,storageWarning()));
  }
  if(req.method==='POST'&&action==='chunk'){
    if(state.status!=='upload') return json(res,409,{error:'Produzione già avviata'});
    const n=Number(req.query.n); if(!Number.isInteger(n)||n<0||n>=state.chunks) return json(res,400,{error:'Blocco non valido'});
    const data=await readBody(req); if(!data.length||data.length>4*1024*1024) return json(res,400,{error:'Blocco troppo grande'});
    await put(`jobs/${id}/input/${String(n).padStart(5,'0')}.part`,data,{access:'private',allowOverwrite:true,cacheControlMaxAge:0});
    markChunk(state,n); state.ratio=0.08*state.received/state.chunks;
    state.phase=`Carico la demo online · blocco ${state.received}/${state.chunks}`; state.updatedAt=Date.now();
    await saveState(state); return json(res,200,{received:state.received,chunks:state.chunks});
  }
  if(req.method==='POST'&&action==='start'){
    await opportunisticCleanup(id);
    if(state.status!=='upload') return json(res,202,publicState(state,storageWarning()));
    if(!uploadComplete(state)){
      // Vercel Blob get() può restituire state.json stale: i blocchi stessi sono la verità.
      const page=await list({prefix:`jobs/${id}/input/`,limit:1000});
      const names=new Set(page.blobs.map(b=>b.pathname));
      const complete=Array.from({length:state.chunks},(_,n)=>`jobs/${id}/input/${String(n).padStart(5,'0')}.part`).every(x=>names.has(x));
      if(!complete) return json(res,409,{error:'Upload incompleto'});
      state.receivedChunks=Array.from({length:state.chunks},(_,n)=>n);state.received=state.chunks;
    }
    state.status='queued';state.phase='In coda sul server gratuito';state.ratio=Math.max(state.ratio,.08);state.updatedAt=Date.now();
    await saveState(state); await dispatchWorker(id);
    return json(res,202,publicState(state,storageWarning()));
  }
  if(req.method==='GET'&&action==='download'){
    await opportunisticCleanup(id); // mai sul job che si sta scaricando
    const kind=String(req.query.kind||'final');
    // Niente cancellazione al singolo GET: l'app puo' dover scaricare
    // ancora stem/meta. Cancella l'ack finale, o la scadenza 2h.
    let path=state.outputs?.[kind];
    if(!path||!path.startsWith(`jobs/${id}/output/`)){
      const page=await list({prefix:`jobs/${id}/output/`,limit:100}).catch(()=>({blobs:[]}));
      const names=new Set(page.blobs.map(b=>b.pathname));
      path=outputCandidates(id,kind).find(x=>names.has(x));
    }
    if(!path) return json(res,404,{error:'File non pronto'});
    const r=await get(path,{access:'private'}); if(!r?.stream) return json(res,404,{error:'File scaduto'});
    cors(res);res.statusCode=200;res.setHeader('content-type',contentTypeFor(path));
    res.setHeader('content-disposition',`attachment; filename="zeno-${kind}.${extFor(path)}"`);
    for await(const chunk of r.stream) res.write(chunk); return res.end();
  }
  return json(res,405,{error:'Operazione non consentita'});
 }catch(e){return json(res,e.status||500,{error:e.message})}
}
