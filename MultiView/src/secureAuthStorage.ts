import AsyncStorage from '@react-native-async-storage/async-storage';
import {NativeModules} from 'react-native';

// ログイン情報(OAuth のトークンと Kick の Client Secret)の保存。以前は AsyncStorage に平文の JSON で
// 置いていた。ネイティブの SecureBox(Android Keystore の鍵で AES-GCM 暗号化)があれば暗号化して保存する。
//  - 読み込み: 暗号化済みなら復号する。平文(旧形式)ならそのまま返し、その場で暗号化して保存し直す。
//  - 鍵が無い/合わない(データ消去・端末移行など、二度と読めない)時は「保存なし」として扱う(再ログイン)。
//  - それ以外の失敗は例外にする(呼び出し側の再試行と「読めない間は上書きしない」仕組みに任せる)。
//  - SecureBox が無い古いバイナリでは従来どおり平文。

type SecureBoxType = {
  encrypt(plain: string): Promise<string>;
  decrypt(sealed: string): Promise<string>;
};

export const sealedPrefix = 'mvenc1:';

export type AuthStorageBackend = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

function defaultBox(): SecureBoxType | undefined {
  return NativeModules.SecureBox as SecureBoxType | undefined;
}

export async function readSecureAuthItem(
  key: string,
  storage: AuthStorageBackend = AsyncStorage,
  box: SecureBoxType | undefined = defaultBox(),
): Promise<string | null> {
  const raw = await storage.getItem(key);
  if (raw == null) {
    return null;
  }
  if (raw.startsWith(sealedPrefix)) {
    if (!box) {
      throw new Error('暗号化された認証情報を読むにはアプリの更新が必要です');
    }
    try {
      return await box.decrypt(raw.slice(sealedPrefix.length));
    } catch (error) {
      if ((error as {code?: string} | null)?.code === 'E_KEY_INVALID') {
        return null;
      }
      throw error;
    }
  }
  // 旧形式(平文)。読めた内容はそのまま使い、暗号化して保存し直す(失敗しても次の保存で暗号化される)。
  if (box) {
    try {
      const sealed = sealedPrefix + (await box.encrypt(raw));
      if ((await storage.getItem(key)) === raw) {
        await storage.setItem(key, sealed);
      }
    } catch {
      // keep the plaintext copy until the next successful write
    }
  }
  return raw;
}

export async function writeSecureAuthItem(
  key: string,
  serialized: string,
  storage: AuthStorageBackend = AsyncStorage,
  box: SecureBoxType | undefined = defaultBox(),
): Promise<void> {
  if (!box) {
    await storage.setItem(key, serialized);
    return;
  }
  await storage.setItem(key, sealedPrefix + (await box.encrypt(serialized)));
}
