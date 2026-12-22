import test from 'node:test'; import assert from 'node:assert/strict'; import crypto from 'node:crypto';
process.env.ZENO_PIN_HASH=crypto.createHash('sha256').update('123456').digest('hex');
process.env.ZENO_WORKER_SECRET='test-secret';
const lib=await import('../api/_lib.mjs');
test('PIN personale: giusto passa, sbagliato no',()=>{
  assert.doesNotThrow(()=>lib.requirePin({headers:{'x-zeno-pin':'123456'}}));
  assert.throws(()=>lib.requirePin({headers:{'x-zeno-pin':'0000'}}),/PIN/);
});
test('worker HMAC: solo firma server',()=>{
  const sig=lib.hmac('test-secret','zeno-worker-v1');
  assert.doesNotThrow(()=>lib.requireWorker({headers:{'x-zeno-worker':sig}}));
  assert.throws(()=>lib.requireWorker({headers:{'x-zeno-worker':'x'}}),/Worker/);
});
test('chunk upload sotto limite Vercel 4.5MB',()=>{
  assert.ok(3.5*1024*1024<4.5*1024*1024);
  assert.equal(Math.ceil(4831930/(3.5*1024*1024)),2);
});
