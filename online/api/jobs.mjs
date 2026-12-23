import crypto from 'node:crypto';
import {json,preflight,readBody,saveState,JOB_TTL_MS,opportunisticCleanup} from './_lib.mjs';
export default async function handler(req,res){
 try{
  if(preflight(req,res)) return;
  if(req.method!=='POST') return json(res,405,{error:'Metodo non consentito'});
  const body=JSON.parse((await readBody(req)).toString()||'{}');
  const size=Number(body.size||0);
  if(!body.filename||size<=0||size>250*1024*1024) return json(res,400,{error:'File non valido o oltre 250 MB'});
  await opportunisticCleanup(); // libera Blob prima di occuparne altro
  const id=crypto.randomUUID();
  const state={id,status:'upload',ratio:0,phase:'Carico la demo online',filename:String(body.filename).slice(0,180),size,
    chunks:Math.ceil(size/(3.5*1024*1024)),received:0,receivedChunks:[],settings:body.settings||{},lyrics:String(body.lyrics||'').slice(0,100000),
    keyText:String(body.keyText||'').slice(0,80),createdAt:Date.now(),updatedAt:Date.now(),expiresAt:Date.now()+JOB_TTL_MS};
  await saveState(state);
  return json(res,201,{jobId:id,chunks:state.chunks,chunkBytes:3.5*1024*1024});
 }catch(e){return json(res,e.status||500,{error:e.message})}
}
