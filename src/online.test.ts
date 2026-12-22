import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { onlineConfigured } from './online';
describe('produzione online ZENO',()=>{
  it('server nascosto, niente PIN/password/token nell app',()=>{
    expect(onlineConfigured()).toBe(true);
    const client=readFileSync('src/online.ts','utf8'); const remix=readFileSync('src/Remix.tsx','utf8');
    expect(client).not.toMatch(/x-zeno-pin|pin/i); expect(remix).not.toMatch(/Indirizzo server|PIN personale|type="password"/);
    expect(client).toMatch(/Non riesco a collegarmi/); expect(client).toMatch(/Failed to fetch\|NetworkError/);
  });
});
