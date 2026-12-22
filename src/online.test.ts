import { describe, expect, it } from 'vitest';
import { onlineConfigured } from './online';
describe('produzione online ZENO',()=>{
  it('richiede HTTPS e PIN, nessun token permanente APK',()=>{
    expect(onlineConfigured({apiUrl:'https://zeno.example',pin:'1234'})).toBe(true);
    expect(onlineConfigured({apiUrl:'http://zeno.example',pin:'1234'})).toBe(false);
    expect(onlineConfigured({apiUrl:'https://zeno.example',pin:''})).toBe(false);
  });
});
