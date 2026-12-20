import React, {forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {Animated, AppState, Easing, StyleSheet, Text, View} from 'react-native';
import {AnimatedEmoteImage} from './AnimatedEmoteImage';
import {estimateTextWidth} from './danmaku';
import {
  danmakuAppearance,
  danmakuBoxHeight,
  danmakuItemX,
  DanmakuMetrics,
  DanmakuStage,
  type DanmakuAppearance,
  type DanmakuCommentStyle,
  type DanmakuPosition,
} from './danmakuEngine';
import {isDanmakuEnabled, isRecentDanmakuDuplicate} from './danmakuQueue';
import {markYouTubeOfficialChatActive, startChatClient} from './chat';
import {YouTubeOfficialChatBridge} from './YouTubeOfficialChatBridge';
import {giftEventFromChatEvent, publishGiftEvent} from './giftEvents';
import type {AppSettings, ChatEvent, DanmakuToken, StreamItem} from './types';

// 弾幕の表示。iOS の NativeDanmakuRenderer と同じく、大きさ・速さ・何段目に出すかは共通エンジン
// (danmakuEngine.ts = iOS の DanmakuEngine.swift と同じ規則)で決め、ここは表示するだけ。
//  - 届いたコメントはすぐに流す(以前のように行が空くまで待つ待ち行列は作らない。iOS と同じ)。
//    待ち行列があると混雑した配信で数分遅れのコメントを延々と流し続け、描画も止まらなかった。
//  - 同時表示は 50 件まで(超えたら古いものから消す)。空いた段が無い時は捨てずにランダムな高さ。
//  - 見た目の設定はコメントを出すたびに今の値を読む(設定画面で変えると再生中の配信にもすぐ効く)。
//  - React の再描画はまとめて行う(届くたびではなく最短 66ms おき)。各コメントは memo 化した
//    部品で、動きはネイティブ側のアニメーション(useNativeDriver)に任せる。

const officialYouTubePrimaryMs = 10000;
/** React の state をまとめて更新する最短の間隔。 */
const flushIntervalMs = 66;
/** 画面から外れたコメントの片付けをまとめる間隔。 */
const removalBatchMs = 100;

type Layout = {
  width: number;
  height: number;
};

type VisibleItem = {
  key: string;
  id: number;
  tokens: DanmakuToken[];
  appearance: DanmakuAppearance;
  fontFamily?: string;
  boxHeight: number;
  y: number;
  x: Animated.Value;
  highlighted: boolean;
};

export type DanmakuCanvasHandle = {
  emit: (event: ChatEvent) => void;
};

type DanmakuCanvasProps = {
  settings: AppSettings;
  active?: boolean;
  children?: React.ReactNode;
};

/**
 * コメントを流す領域だけの部品(チャットには繋がない)。DanmakuOverlay と設定画面のプレビューが使う。
 * emit で渡したコメントを共通エンジンで配置して流す。
 */
export const DanmakuCanvas = forwardRef<DanmakuCanvasHandle, DanmakuCanvasProps>(function DanmakuCanvas(
  {settings, active = true, children},
  ref,
) {
  const [layout, setLayout] = useState<Layout>({width: 0, height: 0});
  const [visible, setVisible] = useState<VisibleItem[]>([]);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const activeRef = useRef(active);
  activeRef.current = active;
  const foregroundRef = useRef(AppState.currentState !== 'background');
  const stageRef = useRef<DanmakuStage | null>(null);
  const pendingRef = useRef<ChatEvent[]>([]);
  const visibleRef = useRef<VisibleItem[]>([]);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFlushAtRef = useRef(0);
  const removalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRemovalsRef = useRef<Set<string>>(new Set());
  const fixedTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const updateVisible = useCallback((updater: (current: VisibleItem[]) => VisibleItem[]) => {
    setVisible(current => {
      const next = updater(current);
      visibleRef.current = next;
      return next;
    });
  }, []);

  // 表示中のコメントと待っているコメントを全部捨てる(タブ切替・背面・大きさの変化)。
  const resetAll = useCallback(() => {
    pendingRef.current = [];
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    if (removalTimerRef.current) {
      clearTimeout(removalTimerRef.current);
      removalTimerRef.current = null;
    }
    pendingRemovalsRef.current.clear();
    fixedTimersRef.current.forEach(timer => clearTimeout(timer));
    fixedTimersRef.current.clear();
    stageRef.current?.clear();
    // アンマウント後に native animation の完了 callback が遅れて発火し、破棄済みの state を
    // 触らないよう、進行中アニメーションを止めてから空にする。
    visibleRef.current.forEach(item => item.x.stopAnimation());
    if (visibleRef.current.length > 0) {
      updateVisible(() => []);
    }
  }, [updateVisible]);

  const scheduleRemoval = useCallback((key: string) => {
    pendingRemovalsRef.current.add(key);
    if (removalTimerRef.current) {
      return;
    }
    removalTimerRef.current = setTimeout(() => {
      removalTimerRef.current = null;
      const keys = pendingRemovalsRef.current;
      pendingRemovalsRef.current = new Set();
      updateVisible(current => current.filter(item => !keys.has(item.key)));
    }, removalBatchMs);
  }, [updateVisible]);

  const flush = useCallback(() => {
    flushTimerRef.current = null;
    const {width, height} = layoutRef.current;
    if (width <= 0 || height <= 0) {
      if (pendingRef.current.length > 0) {
        flushTimerRef.current = setTimeout(flush, 120);
      }
      return;
    }
    lastFlushAtRef.current = Date.now();
    const events = pendingRef.current;
    pendingRef.current = [];
    const current = settingsRef.current;
    const metrics = DanmakuMetrics.fromSettings(
      {width, height},
      current.danmakuFontSize,
      current.danmakuSpeed,
      current.danmakuMaxLines,
    );
    let stage = stageRef.current;
    if (!stage) {
      stage = new DanmakuStage(metrics);
      stageRef.current = stage;
    } else if (!stage.metrics.equals(metrics)) {
      stage.update(metrics);
    }
    const now = Date.now() / 1000;
    const additions: VisibleItem[] = [];
    const evicted = new Set<number>();
    for (const event of events) {
      const prepared = prepareComment(event, current, metrics);
      if (!prepared) {
        continue;
      }
      const placement = stage.add(prepared.position, prepared.width, prepared.boxHeight, now);
      placement.evictedIds.forEach(id => evicted.add(id));
      const item = placement.item;
      const key = `${item.id}:${event.id}`;
      const entry: VisibleItem = {
        key,
        id: item.id,
        tokens: prepared.tokens,
        appearance: prepared.appearance,
        fontFamily: prepared.fontFamily,
        boxHeight: prepared.boxHeight,
        y: Math.round(item.y),
        x: new Animated.Value(danmakuItemX(item, now)),
        highlighted: !!event.highlighted,
      };
      additions.push(entry);
      const remainingMs = Math.max(50, (item.endTime - now) * 1000);
      if (item.position === 'flow') {
        // 等速で左へ。完了(または途中停止)で外す。
        Animated.timing(entry.x, {
          toValue: danmakuItemX(item, item.endTime),
          duration: remainingMs,
          easing: Easing.linear,
          useNativeDriver: true,
        }).start(() => scheduleRemoval(key));
      } else {
        const timer = setTimeout(() => {
          fixedTimersRef.current.delete(key);
          scheduleRemoval(key);
        }, remainingMs);
        fixedTimersRef.current.set(key, timer);
      }
    }
    if (additions.length === 0 && evicted.size === 0) {
      return;
    }
    const dropFixedTimer = (key: string) => {
      const timer = fixedTimersRef.current.get(key);
      if (timer) {
        clearTimeout(timer);
        fixedTimersRef.current.delete(key);
      }
    };
    const kept = additions.filter(item => {
      if (!evicted.has(item.id)) {
        return true;
      }
      item.x.stopAnimation();
      dropFixedTimer(item.key);
      return false;
    });
    updateVisible(list => {
      const next = evicted.size === 0 ? list : list.filter(item => {
        if (!evicted.has(item.id)) {
          return true;
        }
        item.x.stopAnimation();
        dropFixedTimer(item.key);
        return false;
      });
      return kept.length > 0 ? next.concat(kept) : next;
    });
  }, [scheduleRemoval, updateVisible]);

  const emit = useCallback((event: ChatEvent) => {
    if (!activeRef.current || !foregroundRef.current) {
      // 非表示中・背面のイベントは蓄積せず捨てる(復帰時に古い弾幕が雪崩れない・描画もしない)。
      return;
    }
    const pending = pendingRef.current;
    pending.push(event);
    if (pending.length > DanmakuStage.maxDisplayCount) {
      // 一度に出せるのは 50 件まで(それ以上は出してもすぐ消える)。新しい方を残す。
      pending.splice(0, pending.length - DanmakuStage.maxDisplayCount);
    }
    if (flushTimerRef.current) {
      return;
    }
    const wait = Math.max(16, lastFlushAtRef.current + flushIntervalMs - Date.now());
    flushTimerRef.current = setTimeout(flush, wait);
  }, [flush]);

  useImperativeHandle(ref, () => ({emit}), [emit]);

  useEffect(() => {
    // Fold/unfold や分割画面で大きさが変わったら、表示中のコメントを捨てて新しい大きさで始め直す
    // (動いているネイティブアニメーションは古い大きさのまま流れてしまうため)。
    resetAll();
    stageRef.current = null;
  }, [layout.width, layout.height, resetAll]);

  useEffect(() => {
    if (!active) {
      // 視聴タブが他タブの下に隠れている間はアニメーションを完全に止める。
      resetAll();
    }
  }, [active, resetAll]);

  useEffect(() => {
    // 背面ではコメントを描かない(音声だけ流れている間の発熱を抑える)。
    const subscription = AppState.addEventListener('change', state => {
      const foreground = state !== 'background';
      foregroundRef.current = foreground;
      if (!foreground) {
        resetAll();
      }
    });
    return () => subscription.remove();
  }, [resetAll]);

  useEffect(() => resetAll, [resetAll]);

  return (
    <View
      pointerEvents="none"
      style={styles.overlay}
      onLayout={event => {
        const {width, height} = event.nativeEvent.layout;
        setLayout(previous => (previous.width === width && previous.height === height ? previous : {width, height}));
      }}>
      {visible.map(item => (
        <DanmakuItemView key={item.key} item={item} />
      ))}
      {children}
    </View>
  );
});

// React.memo: 親(StreamPlayer等)の再レンダー毎にオーバーレイ全体を再構築しない。
// props は stream/settings(実変更時のみ identity が変わる)と active のみ。
export const DanmakuOverlay = React.memo(function DanmakuOverlay({
  stream,
  settings,
  active = true,
}: {
  stream: StreamItem;
  settings: AppSettings;
  active?: boolean;
}) {
  const canvasRef = useRef<DanmakuCanvasHandle>(null);
  const recentEventsRef = useRef<Map<string, number>>(new Map());
  const officialYouTubeActiveUntilRef = useRef(0);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // 視聴タブが背面(opacity 0)の間の新規イベントは ref 経由で即捨てる。state だと
  // enqueueEvent の identity が変わり chat client が再接続されてしまう。
  const activeRef = useRef(active);
  activeRef.current = active;
  const showDanmaku = settings.showDanmaku;

  const enqueueEvent = useCallback(
    (event: ChatEvent) => {
      if (!activeRef.current) {
        return;
      }
      if (isOfficialYouTubeEvent(event)) {
        officialYouTubeActiveUntilRef.current = Date.now() + officialYouTubePrimaryMs;
        markYouTubeOfficialChatActive(stream.id, officialYouTubeActiveUntilRef.current);
      } else if (isSuppressedYouTubeFallback(event, officialYouTubeActiveUntilRef.current)) {
        return;
      }
      if (isRecentDanmakuDuplicate(event, recentEventsRef.current)) {
        return;
      }
      const giftEvent = giftEventFromChatEvent(stream.id, event);
      if (giftEvent) {
        publishGiftEvent(stream.id, giftEvent);
      }
      canvasRef.current?.emit(event);
    },
    [stream.id],
  );
  const ignoreStatus = useCallback(() => undefined, []);

  useEffect(() => {
    if (!showDanmaku) {
      return;
    }
    const recentEvents = recentEventsRef.current;
    const client = startChatClient(
      stream,
      settingsRef.current,
      enqueueEvent,
      ignoreStatus,
    );
    return () => {
      client.stop();
      recentEvents.clear();
      officialYouTubeActiveUntilRef.current = 0;
      markYouTubeOfficialChatActive(stream.id, 0);
    };
  }, [enqueueEvent, ignoreStatus, showDanmaku, stream]);

  if (!isDanmakuEnabled(settings)) {
    return null;
  }

  return (
    <DanmakuCanvas ref={canvasRef} settings={settings} active={active}>
      {stream.platform === 'youtube' && (
        <YouTubeOfficialChatBridge stream={stream} onEvent={enqueueEvent} onStatus={ignoreStatus} />
      )}
    </DanmakuCanvas>
  );
});

type PreparedComment = {
  tokens: DanmakuToken[];
  appearance: DanmakuAppearance;
  fontFamily?: string;
  position: DanmakuPosition;
  width: number;
  boxHeight: number;
};

// コメント 1 件の中身と大きさ(iOS の NativeDanmakuRenderer.emit / makeCommentView と同じ規則)。
export function prepareComment(event: ChatEvent, settings: AppSettings, metrics: DanmakuMetrics): PreparedComment | null {
  const text = event.text.trim();
  if (!text && !event.superInfo) {
    return null;
  }
  if (settings.danmakuMaxLength > 0 && text.length > settings.danmakuMaxLength) {
    return null;
  }
  // 絵文字を出さない設定なら画像を除く。文字が残らない(絵文字だけの)コメントは流さない。
  const tokens = settings.showEmotes ? event.tokens : event.tokens.filter(token => token.kind === 'text');
  const hasVisibleContent = tokens.some(token => token.kind === 'image' || token.text.trim().length > 0);
  if (!hasVisibleContent) {
    return null;
  }
  const style: DanmakuCommentStyle = event.style ?? {};
  const position = style.position ?? 'flow';
  const highlighted = !!event.highlighted;
  const emojiScale = settings.danmakuEmojiScale ?? 1;
  let appearance = danmakuAppearance(metrics, style, highlighted, settings.danmakuOpacity, emojiScale);
  let width = commentWidth(tokens, appearance);
  const stageWidth = metrics.stageSize.width;
  if (position !== 'flow' && stageWidth > 0 && width > stageWidth) {
    // 上/下に固定するコメントが画面より広い時は、収まる大きさまで縮める(公式と同じ)。
    appearance = danmakuAppearance(metrics, style, highlighted, settings.danmakuOpacity, emojiScale, stageWidth / width);
    width = commentWidth(tokens, appearance);
  }
  const containsImage = tokens.some(token => token.kind === 'image');
  return {
    tokens,
    appearance,
    fontFamily: style.fontFace === 'mincho' ? 'serif' : style.fontFace === 'gothic' ? 'sans-serif' : undefined,
    position,
    width,
    boxHeight: danmakuBoxHeight(appearance, containsImage),
  };
}

function commentWidth(tokens: DanmakuToken[], appearance: DanmakuAppearance): number {
  let width = appearance.horizontalPadding * 2;
  for (const token of tokens) {
    if (token.kind === 'image') {
      width += appearance.imageSide + appearance.imageGap * 2;
    } else {
      // 太字(900)は普通の太さより少し幅がある。
      width += estimateTextWidth(token.text, appearance.fontSize) * 1.04;
    }
  }
  return Math.ceil(width);
}

const DanmakuItemView = React.memo(function DanmakuItemView({item}: {item: VisibleItem}) {
  const {appearance} = item;
  const textStyle = {
    fontSize: appearance.fontSize,
    lineHeight: Math.round(appearance.lineHeight),
    textShadowRadius: appearance.shadowRadius,
    textShadowOffset: {width: appearance.shadowOffset, height: appearance.shadowOffset},
    ...(appearance.textColor === '#ffffff' ? null : {color: appearance.textColor}),
    ...(appearance.shadowColor === '#000000' ? null : {textShadowColor: appearance.shadowColor}),
    ...(item.fontFamily ? {fontFamily: item.fontFamily} : null),
  };
  return (
    <Animated.View
      style={[
        styles.item,
        item.highlighted && styles.highlighted,
        item.highlighted && {
          paddingHorizontal: appearance.horizontalPadding - appearance.borderWidth,
          borderWidth: appearance.borderWidth,
          borderRadius: appearance.cornerRadius,
        },
        {
          top: item.y,
          height: item.boxHeight,
          opacity: appearance.opacity,
          transform: [{translateX: item.x}],
        },
      ]}>
      {item.tokens.map((token, index) =>
        token.kind === 'image' ? (
          <AnimatedEmoteImage
            key={`${item.key}:img:${index}`}
            url={token.url}
            style={{
              width: appearance.imageSide,
              height: appearance.imageSide,
              marginHorizontal: appearance.imageGap,
            }}
          />
        ) : (
          <Text key={`${item.key}:txt:${index}`} style={[styles.text, textStyle]}>
            {token.text}
          </Text>
        ),
      )}
    </Animated.View>
  );
});

function isOfficialYouTubeEvent(event: ChatEvent): boolean {
  return event.platform === 'youtube' && event.id.startsWith('yt-dom:');
}

function isSuppressedYouTubeFallback(event: ChatEvent, officialActiveUntil: number): boolean {
  return event.platform === 'youtube' && !isOfficialYouTubeEvent(event) && Date.now() < officialActiveUntil;
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 12,
    elevation: 12,
    overflow: 'hidden',
  },
  item: {
    position: 'absolute',
    left: 0,
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'nowrap',
  },
  highlighted: {
    borderColor: '#ffe46b',
    backgroundColor: 'rgba(255, 222, 80, 0.12)',
  },
  text: {
    color: '#fff',
    fontWeight: '900',
    textShadowColor: 'rgba(0,0,0,0.95)',
    includeFontPadding: false,
  },
});
