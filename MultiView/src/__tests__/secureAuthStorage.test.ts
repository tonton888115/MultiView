jest.mock('@react-native-async-storage/async-storage', () => ({getItem: jest.fn(), setItem: jest.fn()}));

import {readSecureAuthItem, sealedPrefix, writeSecureAuthItem} from '../secureAuthStorage';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: jest.fn(async (key: string) => data.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      data.set(key, value);
    }),
  };
}

const box = {
  encrypt: jest.fn(async (plain: string) => `X${plain}`),
  decrypt: jest.fn(async (sealed: string) => sealed.slice(1)),
};

describe('secure auth storage', () => {
  it('writes sealed data and reads it back', async () => {
    const storage = memoryStorage();
    await writeSecureAuthItem('auth', '{"a":1}', storage, box);
    expect(storage.data.get('auth')).toBe(`${sealedPrefix}X{"a":1}`);
    expect(await readSecureAuthItem('auth', storage, box)).toBe('{"a":1}');
  });

  it('reads legacy plaintext and re-saves it sealed', async () => {
    const storage = memoryStorage({auth: '{"legacy":true}'});
    expect(await readSecureAuthItem('auth', storage, box)).toBe('{"legacy":true}');
    expect(storage.data.get('auth')).toBe(`${sealedPrefix}X{"legacy":true}`);
  });

  it('treats a lost key as signed out but rethrows transient failures', async () => {
    const storage = memoryStorage({auth: `${sealedPrefix}Xsecret`});
    const lost = {...box, decrypt: jest.fn(async () => Promise.reject(Object.assign(new Error('gone'), {code: 'E_KEY_INVALID'})))};
    expect(await readSecureAuthItem('auth', storage, lost)).toBeNull();
    const busy = {...box, decrypt: jest.fn(async () => Promise.reject(Object.assign(new Error('busy'), {code: 'E_SECURE_BOX'})))};
    await expect(readSecureAuthItem('auth', storage, busy)).rejects.toThrow('busy');
    expect(storage.data.get('auth')).toBe(`${sealedPrefix}Xsecret`);
  });

  it('keeps plaintext when the native module is missing', async () => {
    const storage = memoryStorage();
    await writeSecureAuthItem('auth', '{"a":1}', storage, undefined);
    expect(storage.data.get('auth')).toBe('{"a":1}');
    expect(await readSecureAuthItem('auth', storage, undefined)).toBe('{"a":1}');
  });
});
