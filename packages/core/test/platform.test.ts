import { describe, expect, it } from 'vitest';
import { localEngineSupported } from '../src/tashkeel-local.ts';

describe('platform support', () => {
  it('runs the local tashkeel engine everywhere onnxruntime-node has a binary', () => {
    expect(localEngineSupported('darwin', 'arm64')).toBe(true);
    expect(localEngineSupported('darwin', 'x64')).toBe(false);
    expect(localEngineSupported('win32', 'x64')).toBe(true);
    expect(localEngineSupported('linux', 'arm64')).toBe(true);
  });
});
