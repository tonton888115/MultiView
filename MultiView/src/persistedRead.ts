// 保存データの読み込み。読めなかった(getItem が失敗した)ことを「保存なし」と区別して返す。
// 以前は失敗を null にしていたため、起動時に空の一覧/旧キーの古い一覧で上書き保存され、
// 視聴タブや設定が消えることがあった。
export type PersistedRead = {ok: true; value: string | null} | {ok: false};

export type PersistedReadBackend = {
  getItem(key: string): Promise<string | null>;
};

export async function readPersistedItem(
  storage: PersistedReadBackend,
  key: string,
  legacyKey?: string,
): Promise<PersistedRead> {
  try {
    const current = await storage.getItem(key);
    if (current !== null || !legacyKey) {
      return {ok: true, value: current};
    }
    return {ok: true, value: await storage.getItem(legacyKey)};
  } catch {
    return {ok: false};
  }
}
