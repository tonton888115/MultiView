import {bytesFromBase64, secureRandomBytes, secureRandomString} from '../secureRandom';

describe('secure random for OAuth state / PKCE', () => {
  it('decodes base64 from the native SecureBox', () => {
    expect(Array.from(bytesFromBase64('AAEC/w=='))).toEqual([0, 1, 2, 255]);
  });

  it('prefers Web Crypto when available', async () => {
    const getRandomValues = jest.fn((array: Uint8Array) => array.fill(7));
    const nativeRandomBytes = jest.fn();
    const bytes = await secureRandomBytes(4, {getRandomValues, nativeRandomBytes});
    expect(Array.from(bytes)).toEqual([7, 7, 7, 7]);
    expect(nativeRandomBytes).not.toHaveBeenCalled();
  });

  it('uses the native generator when Web Crypto is missing', async () => {
    const nativeRandomBytes = jest.fn(async () => 'AAECAwQF');
    const bytes = await secureRandomBytes(3, {nativeRandomBytes});
    expect(Array.from(bytes)).toEqual([0, 1, 2]);
    expect(nativeRandomBytes).toHaveBeenCalledWith(3);
  });

  it('falls back to the legacy generator only when no secure source works', async () => {
    const random = jest.spyOn(Math, 'random');
    const bytes = await secureRandomBytes(5, {nativeRandomBytes: async () => Promise.reject(new Error('x'))});
    expect(bytes).toHaveLength(5);
    expect(random).toHaveBeenCalled();
    random.mockRestore();
  });

  it('maps bytes onto the alphabet without modulo bias (out-of-range bytes are skipped)', async () => {
    // alphabet of 3 -> bytes >= 255 are rejected
    const queue = [255, 0, 255, 1, 2, 5];
    const getRandomValues = (array: Uint8Array) => {
      for (let i = 0; i < array.length; i += 1) {
        array[i] = queue.length ? queue.shift()! : 0;
      }
      return array;
    };
    expect(await secureRandomString(4, 'abc', {getRandomValues})).toBe('abcc');
  });

  it('produces strings of the requested length from the given alphabet', async () => {
    let counter = 0;
    const getRandomValues = (array: Uint8Array) => array.map(() => (counter += 37) % 256);
    const value = await secureRandomString(64, 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~', {getRandomValues});
    expect(value).toHaveLength(64);
    expect(value).toMatch(/^[A-Za-z0-9\-._~]{64}$/);
  });
});
