import {makeStream} from './playback';
import {platformIds} from './platforms';
import type {PlatformId, StreamItem} from './types';

// 同じ配信(同じ id)が2回以上あれば、最初の1つだけ残す。
// id は makeStream が決める(サービス + 正規化したチャンネル名の小文字)。以前の版は Kick などでも
// 先頭の @ を残して保存していたため、'@name' と 'name' が別のタブとして保存されていることがあり、
// 今の正規化では同じ id になる。重複したまま表示すると、同じ配信が2枠で二重に再生され、
// React の key と音量の保存先(id ごと)もぶつかる。
export function uniqueStreams(streams: StreamItem[]): StreamItem[] {
  const seen = new Set<string>();
  return streams.filter(stream => {
    if (seen.has(stream.id)) {
      return false;
    }
    seen.add(stream.id);
    return true;
  });
}

// 起動時に保存データから視聴タブを戻す。知らないサービス・空のチャンネル(追加の画面では
// 追加できないもの)は捨て、同じ配信は1つにまとめる。一覧でなければ null(=戻さない)。
export function restoreSavedStreams(parsed: unknown): StreamItem[] | null {
  if (!Array.isArray(parsed)) {
    return null;
  }
  const restored: StreamItem[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const {platform, channel} = entry as {platform?: unknown; channel?: unknown};
    if (!platformIds.includes(platform as PlatformId) || typeof channel !== 'string') {
      continue;
    }
    const stream = makeStream(platform as PlatformId, channel);
    if (stream.channel) {
      restored.push(stream);
    }
  }
  return uniqueStreams(restored);
}

// 音量(配信の id → 0〜1)。数でない値は捨て、範囲の外は 0〜1 に収める(音量を変える操作と同じ範囲)。
export function restoreSavedVolumes(parsed: unknown): Record<string, number> | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const volumes: Record<string, number> = {};
  for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      volumes[id] = Math.max(0, Math.min(1, value));
    }
  }
  return volumes;
}
