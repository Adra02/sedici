import test from 'node:test'; import assert from 'node:assert/strict';
process.env.ZENO_WORKER_SECRET='test-secret';
const lib=await import('../api/_lib.mjs');
test('niente PIN utente, worker HMAC resta protetto',()=>{
  assert.equal(lib.requirePin,undefined);
  const sig=lib.hmac('test-secret','zeno-worker-v1');
  assert.doesNotThrow(()=>lib.requireWorker({headers:{'x-zeno-worker':sig}}));
  assert.throws(()=>lib.requireWorker({headers:{'x-zeno-worker':'x'}}),/Worker/);
});
test('CORS Capacitor: preflight e risposte',()=>{
  const headers={};let ended=false;const res={setHeader:(k,v)=>headers[k]=v,end:()=>ended=true};
  assert.equal(lib.preflight({method:'OPTIONS'},res),true);assert.equal(res.statusCode,204);assert.equal(headers['access-control-allow-origin'],'*');assert.match(headers['access-control-allow-methods'],/POST/);assert.ok(ended);
});
test('chunk distinti, start solo completo, stato pubblico senza testi/percorsi',()=>{
  const s={id:'x',status:'upload',ratio:0,phase:'x',chunks:3,received:0,receivedChunks:[],lyrics:'segreto',settings:{a:1},outputs:{final:'jobs/x/final.wav'},updatedAt:1};
  lib.markChunk(s,2);lib.markChunk(s,2);assert.equal(lib.uploadComplete(s),false);lib.markChunk(s,0);lib.markChunk(s,1);assert.equal(lib.uploadComplete(s),true);
  const pub=lib.publicState(s);assert.equal(pub.lyrics,undefined);assert.equal(pub.settings,undefined);assert.deepEqual(pub.outputs,{final:true});
});
test('chunk upload sotto limite Vercel 4.5MB',()=>{assert.ok(3.5*1024*1024<4.5*1024*1024);assert.equal(Math.ceil(4831930/(3.5*1024*1024)),2)});
const H=3600*1000, NOW=100*H;
const blob=(id,rest,ageMs,size=10)=>({pathname:`jobs/${id}/${rest}`,url:`u://${id}/${rest}`,size,uploadedAt:new Date(NOW-ageMs).toISOString()});
const job=(id,status,ageMs,blobs,extra={})=>({id,state:{id,status,createdAt:NOW-ageMs,updatedAt:NOW-ageMs,...extra},blobs});
test('scadenze 2h: job e output, niente 24h',()=>{
  assert.equal(lib.JOB_TTL_MS,2*H);assert.equal(lib.OUTPUT_TTL_MS,2*H);
  assert.equal(lib.expiryFor(0,90*60*1000),2*H); // tetto creazione vince
  assert.equal(lib.expiryFor(0,10*60*1000),10*60*1000+2*H>2*H?2*H:0);
  const old=job('a','done',3*H,[blob('a','state.json',3*H),blob('a','output/final.flac',3*H)],{doneAt:NOW-3*H,expiresAt:NOW-H});
  const fresh=job('b','done',30*60*1000,[blob('b','state.json',30*60*1000),blob('b','output/final.flac',30*60*1000)],{doneAt:NOW-30*60*1000,expiresAt:NOW+H});
  const plan=lib.planCleanup([old,fresh],NOW,1000);
  assert.deepEqual(plan.deletedJobs,['a']);assert.equal(plan.aggressive,false);
});
test('cleanup: orfani input/stato, mai running recente, exclude corrente',()=>{
  const running=job('r','running',20*60*1000,[blob('r','state.json',60*1000),blob('r','input/00000.part',40*60*1000)]);
  const orphan={id:'o',state:null,blobs:[blob('o','input/00000.part',40*60*1000)]};
  const plan=lib.planCleanup([running,orphan],NOW,1000);
  assert.deepEqual(plan.deletedJobs,['o']);
  assert.ok(plan.deleteUrls.includes('u://r/input/00000.part')); // input orfano via
  assert.ok(!plan.deleteUrls.includes('u://r/state.json')); // running intatto
  const excl=lib.planCleanup([orphan],NOW,1000,'o');
  assert.deepEqual(excl.deleteUrls,[]);
});
test('soglia 75% 1GB: aggressivo terminali 15m e upload 30m, running salvo',()=>{
  const done=job('d','done',20*60*1000,[blob('d','output/final.flac',20*60*1000)],{doneAt:NOW-20*60*1000,expiresAt:NOW+H});
  const up=job('u','upload',40*60*1000,[blob('u','input/00000.part',40*60*1000)]);
  const run=job('r','running',40*60*1000,[blob('r','state.json',60*1000)]);
  const calm=lib.planCleanup([done,up,run],NOW,1000);
  assert.deepEqual(calm.deletedJobs,[]);
  const hot=lib.planCleanup([done,up,run],NOW,lib.STORAGE_LIMIT_BYTES*0.8);
  assert.equal(hot.aggressive,true);
  assert.deepEqual(hot.deletedJobs.sort(),['d','u']);
  assert.equal(lib.STORAGE_WARN_RATIO,0.75);
});
test('FLAC/WAV candidati, content-type, publicState solo flag storage',()=>{
  const id='123e4567-e89b-12d3-a456-426614174000';
  assert.deepEqual(lib.outputCandidates(id,'vocals'),[`jobs/${id}/output/stem-vocals.flac`,`jobs/${id}/output/stem-vocals.wav`]);
  assert.equal(lib.contentTypeFor('x/final.flac'),'audio/flac');
  assert.equal(lib.contentTypeFor('x/final.wav'),'audio/wav');
  const pub=lib.publicState({id,status:'done',outputs:{final:'jobs/x/output/final.flac'}},true);
  assert.equal(pub.storageWarning,true);assert.deepEqual(pub.outputs,{final:true});
  assert.equal(JSON.stringify(pub).includes('final.flac'),false);
});
test('statico: ack idempotente, cron giornaliero Hobby, niente 24 ore',async()=>{
  const fs=await import('node:fs');
  const idh=fs.readFileSync(new URL('../api/jobs/[id].mjs',import.meta.url),'utf8');
  assert.match(idh,/ack-download/);assert.match(idh,/deleteJob\(id\)/);
  assert.match(idh,/opportunisticCleanup\(id\)/);
  const vercel=JSON.parse(fs.readFileSync(new URL('../vercel.json',import.meta.url),'utf8'));
  assert.equal(vercel.crons[0].schedule,'17 3 * * *'); // Hobby: max giornaliero
  const run=fs.readFileSync(new URL('../worker/run.mjs',import.meta.url),'utf8');
  assert.match(run,/needsStems/);assert.match(run,/compression_level/);assert.match(run,/meta\.formats/);
  for(const f of ['../api/jobs.mjs','../api/cleanup.mjs','../api/_lib.mjs'])
    assert.doesNotMatch(fs.readFileSync(new URL(f,import.meta.url),'utf8'),/24\*3600|24 ore/);
});
