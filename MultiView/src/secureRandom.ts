import {NativeModules} from 'react-native';

// OAuth の state と PKCE の code_verifier に使う乱数。Math.random() は暗号用ではない
// (出力から内部状態を推測できる)ので、OS の暗号用乱数を使う。
//  1. globalThis.crypto.getRandomValues があればそれ(Web Crypto)。
//  2. 無ければネイティブの SecureBox.randomBytes(Android の SecureRandom)。
//  3. どちらも無い古いバイナリでだけ Math.random() に戻す(従来の動作)。

type RandomSource = {
  getRandomValues?: (array: Uint8Array) => Uint8Array;
  nativeRandomBytes?: (count: number) => Promise<string>;
};

const base64Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/* eslint-disable no-bitwise */
export function bytesFromBase64(value: string): Uint8Array {
  const clean = value.replace(/[^A-Za-z0-9+/]/g, '');
  const output: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    buffer = (buffer << 6) | base64Chars.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(output);
}
/* eslint-enable no-bitwise */

function defaultSource(): RandomSource {
  const webCrypto = (globalThis as {crypto?: {getRandomValues?: (array: Uint8Array) => Uint8Array}}).crypto;
  const box = NativeModules.SecureBox as {randomBytes?: (count: number) => Promise<string>} | undefined;
  return {
    getRandomValues: typeof webCrypto?.getRandomValues === 'function'
      ? array => webCrypto.getRandomValues!(array)
      : undefined,
    nativeRandomBytes: typeof box?.randomBytes === 'function'
      ? count => box.randomBytes!(count)
      : undefined,
  };
}

export async function secureRandomBytes(count: number, source: RandomSource = defaultSource()): Promise<Uint8Array> {
  if (source.getRandomValues) {
    return source.getRandomValues(new Uint8Array(count));
  }
  if (source.nativeRandomBytes) {
    try {
      const bytes = bytesFromBase64(await source.nativeRandomBytes(count));
      if (bytes.length >= count) {
        return bytes.slice(0, count);
      }
    } catch {
      // fall through to the legacy generator below
    }
  }
  return Uint8Array.from({length: count}, () => Math.floor(Math.random() * 256));
}

/** alphabet から一様に length 文字を選ぶ(剰余の偏りを避けるため範囲外のバイトは捨てる)。 */
export async function secureRandomString(
  length: number,
  alphabet: string,
  source: RandomSource = defaultSource(),
): Promise<string> {
  const limit = 256 - (256 % alphabet.length);
  let output = '';
  while (output.length < length) {
    const bytes = await secureRandomBytes((length - output.length) * 2, source);
    for (const byte of bytes) {
      if (byte < limit) {
        output += alphabet[byte % alphabet.length];
        if (output.length === length) {
          break;
        }
      }
    }
  }
  return output;
}
