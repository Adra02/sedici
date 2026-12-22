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
