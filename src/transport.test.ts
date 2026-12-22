import { describe, expect, test } from 'vitest';
import { playbackPosition, shouldSwitchToStudioRender, transportStartMode } from './transport';

describe('transport immediato', () => {
  test('pausa salva la posizione precisa dall’ancora audio, non dal frame UI', () => {
    expect(playbackPosition({ startedAt: 100, startPos: 12.5 }, 103.25, 12.4, 180)).toBeCloseTo(15.75, 6);
    expect(playbackPosition(undefined, 103, 7, 180)).toBe(7);
    expect(playbackPosition({ startedAt: 100, startPos: 179 }, 105, 0, 180)).toBe(180);
  });

  test('Studio non in cache non blocca Play: parte grezzo e renderizza dopo', () => {
    expect(transportStartMode(true, false)).toBe('raw-now-render-later');
    expect(transportStartMode(true, true)).toBe('studio');
    expect(transportStartMode(false, false)).toBe('raw');
  });

  test('render tardivo non riavvia audio dopo pausa o nuovo play', () => {
    expect(shouldSwitchToStudioRender({ tokenAtStart: 3, currentToken: 3, playing: true, recording: false })).toBe(true);
    expect(shouldSwitchToStudioRender({ tokenAtStart: 3, currentToken: 4, playing: true, recording: false })).toBe(false);
    expect(shouldSwitchToStudioRender({ tokenAtStart: 3, currentToken: 3, playing: false, recording: false })).toBe(false);
    expect(shouldSwitchToStudioRender({ tokenAtStart: 3, currentToken: 3, playing: true, recording: true })).toBe(false);
  });
});
