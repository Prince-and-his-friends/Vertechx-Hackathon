import { describe, expect, it } from 'vitest';
import { chooseAmbientMode } from './ambientMode.js';

const desk = { width: 1440, reducedMotion: false, hasWebGL2: true };

describe('chooseAmbientMode', () => {
  it('uses WebGL on desktop HQ / forensics / audit', () => {
    expect(chooseAmbientMode({ ...desk, pathname: '/hq' })).toBe('webgl');
    expect(chooseAmbientMode({ ...desk, pathname: '/forensics' })).toBe('webgl');
    expect(chooseAmbientMode({ ...desk, pathname: '/audit' })).toBe('webgl');
  });
  it('never uses WebGL on trustee or center routes', () => {
    expect(chooseAmbientMode({ ...desk, pathname: '/trustee' })).toBe('css');
    expect(chooseAmbientMode({ ...desk, pathname: '/center/401' })).toBe('css');
  });
  it('falls back to CSS for reduced motion, phones, no WebGL2, or a failed/slow GPU', () => {
    expect(chooseAmbientMode({ ...desk, pathname: '/hq', reducedMotion: true })).toBe('css');
    expect(chooseAmbientMode({ ...desk, pathname: '/hq', width: 375 })).toBe('css');
    expect(chooseAmbientMode({ ...desk, pathname: '/hq', width: 768 })).toBe('css');
    expect(chooseAmbientMode({ ...desk, pathname: '/hq', hasWebGL2: false })).toBe('css');
    expect(chooseAmbientMode({ ...desk, pathname: '/hq', failed: true })).toBe('css');
  });
  it('honours the manual off switch', () => {
    expect(chooseAmbientMode({ ...desk, pathname: '/hq', override: 'off' })).toBe('css');
  });
});
