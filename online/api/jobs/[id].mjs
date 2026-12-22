import {json,cors,preflight,readBody,publicState,markChunk,uploadComplete,loadState,saveState,dispatchWorker,put,get,list} from '../_lib.mjs';
export default async function handler(req,res){
 try{
  if(preflight(req,res)) return;
  const id=req.query.id; const state=await loadState(id);
  if(!state||state.expiresAt<Date.now()) return json(res,404,{error:'Lavoro non trovato o scaduto'});
  const action=req.query.action||'';
  if(req.method==='GET'&&!action){
    if(state.status!=='done'){
      const page=await list({prefix:`jobs/${id}/output/`,limit:100}).catch(()=>({blobs:[]}));
      const names=new Set(page.blobs.map(b=>b.pathname));
      if(names.has(`jobs/${id}/output/final.wav`)&&names.has(`jobs/${id}/output/meta.json`)){
        const map={final:'final.wav',meta:'meta.json',vocals:'stem-vocals.wav',beat:'stem-beat.wav',doppie:'stem-doppie.wav',sporche:'stem-sporche.wav',armonie:'stem-armonie.wav'};
        state.outputs=Object.fromEntries(Object.entries(map).filter(([,n])=>names.has(`jobs/${id}/output/${n}`)).map(([k,n])=>[k,`jobs/${id}/output/${n}`]));
        state.status='done';state.ratio=1;state.phase='Traccia pronta da scaricare';state.updatedAt=Date.now();
      }
    }
    return json(res,200,publicState(state));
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
    if(state.status!=='upload') return json(res,202,publicState(state));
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
    return json(res,202,publicState(state));
  }
  if(req.method==='GET'&&action==='download'){
    const kind=String(req.query.kind||'final');
    const map={final:'final.wav',meta:'meta.json',vocals:'stem-vocals.wav',beat:'stem-beat.wav',doppie:'stem-doppie.wav',sporche:'stem-sporche.wav',armonie:'stem-armonie.wav'};
    const path=state.outputs?.[kind]||(map[kind]?`jobs/${id}/output/${map[kind]}`:null); if(!path) return json(res,404,{error:'File non pronto'});
    const r=await get(path,{access:'private'}); if(!r?.stream) return json(res,404,{error:'File scaduto'});
    cors(res);res.statusCode=200;res.setHeader('content-type',kind==='meta'?'application/json':'audio/wav');
    res.setHeader('content-disposition',`attachment; filename="zeno-${kind}.${kind==='meta'?'json':'wav'}"`);
    for await(const chunk of r.stream) res.write(chunk); return res.end();
  }
  return json(res,405,{error:'Operazione non consentita'});
 }catch(e){return json(res,e.status||500,{error:e.message})}
}
