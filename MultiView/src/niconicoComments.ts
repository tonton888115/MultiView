// ニコ生 NDGR コメントの中継。コメントは隠しセッション WebView 内(niconico.ts の
// niconicoSessionScript)で取得され、NiconicoNativePlayer(App.tsx) が postMessage を受けて
// pushNiconicoComment を呼ぶ。DanmakuOverlay は chat.ts 経由で subscribe して弾幕表示する。
// raidFollow と同様、プレイヤー階層を跨ぐ通知を props 多層伝播せず module-level で配る。

import {niconicoNamedColors, type DanmakuCommentStyle} from './danmakuEngine';

export type NiconicoComment = {id?: string; text: string; author?: string; style?: DanmakuCommentStyle};

/** 隠しセッション WebView から届いたコメントのコマンド(位置・大きさ・色・書体・半透明)を確かめて取り出す。 */
export function niconicoCommentStyle(raw: unknown): DanmakuCommentStyle | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const value = raw as Record<string, unknown>;
  const style: DanmakuCommentStyle = {};
  if (value.position === 'top' || value.position === 'bottom') {
    style.position = value.position;
  }
  if (value.size === 'big' || value.size === 'small') {
    style.size = value.size;
  }
  if (typeof value.color === 'string' && /^#[0-9a-f]{6}$/i.test(value.color)) {
    style.color = value.color.toLowerCase();
  } else if (typeof value.namedColor === 'number' && Number.isInteger(value.namedColor)) {
    style.color = niconicoNamedColors[value.namedColor];
  }
  if (value.fontFace === 'mincho' || value.fontFace === 'gothic') {
    style.fontFace = value.fontFace;
  }
  if (value.translucent === true) {
    style.translucent = true;
  }
  return Object.keys(style).length > 0 ? style : undefined;
}
type Listener = (comment: NiconicoComment) => void;

const listeners = new Map<string, Set<Listener>>();

export function subscribeNiconicoComments(programId: string, listener: Listener): () => void {
  const key = programId.trim();
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = listeners.get(key);
    if (!current) {
      return;
    }
    current.delete(listener);
    if (current.size === 0) {
      listeners.delete(key);
    }
  };
}

export function pushNiconicoComment(programId: string, comment: NiconicoComment): void {
  const set = listeners.get(programId.trim());
  if (!set) {
    return;
  }
  set.forEach(listener => {
    try {
      listener(comment);
    } catch {
      // listener errors must not break the session
    }
  });
}
