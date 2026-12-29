import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Animated, AppState, StyleSheet, Text} from 'react-native';
import type {StreamItem} from '../types';
import {fetchViewerCount, viewerCountOffline} from '../viewerCount';
import {chromeAutoHideDelayMs} from '../useAutoHidingChrome';

export const ViewerCountBadge = React.memo(function ViewerCountBadge({
  stream,
  externalCount,
  visible,
  active = true,
}: {
  stream: StreamItem;
  externalCount?: number | null;
  visible: boolean;
  active?: boolean;
}) {
  const [count, setCount] = useState<number | null>(null);
  const opacity = useRef(new Animated.Value(0)).current;
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const reveal = useCallback(() => {
    clearHideTimer();
    Animated.timing(opacity, {
      toValue: 1,
      duration: 140,
      useNativeDriver: true,
    }).start();
    hideTimerRef.current = setTimeout(() => {
      Animated.timing(opacity, {
        toValue: 0,
        duration: 520,
        useNativeDriver: true,
      }).start();
      hideTimerRef.current = null;
    }, chromeAutoHideDelayMs);
  }, [clearHideTimer, opacity]);

  useEffect(() => {
    if (externalCount != null && externalCount >= 0) {
      setCount(Math.round(externalCount));
      reveal();
    }
  }, [externalCount, reveal]);

  useEffect(() => {
    setCount(null);
    opacity.setValue(0);
    clearHideTimer();
  }, [clearHideTimer, opacity, stream.id]);

  useEffect(() => {
    if (visible && count != null && count >= 0) {
      reveal();
    }
  }, [count, reveal, visible]);

  useEffect(() => () => clearHideTimer(), [clearHideTimer]);

  useEffect(() => {
    if (!active) {
      // 視聴タブが背面の間は 30 秒ポーリングを止める。active 復帰でこの effect が
      // 再実行され、即時 refresh + インターバル再開になる。
      return;
    }
    let cancelled = false;
    // 取得中フラグはこの effect の実行ごとに持つ。共有すると、配信の切り替えや視聴タブ復帰の
    // 直後に前の取得がまだ終わっていないだけで最初の取得が飛ばされ、表示が 30 秒遅れる。
    let inFlight = false;
    const refresh = () => {
      if (inFlight) {
        return;
      }
      inFlight = true;
      fetchViewerCount(stream)
        .then(value => {
          if (cancelled || value == null) {
            return;
          }
          if (value === viewerCountOffline) {
            // 配信が終わった。前の数を出し続けない。
            clearHideTimer();
            opacity.setValue(0);
            setCount(null);
            return;
          }
          setCount(value);
          reveal();
        })
        .catch(() => {
          // Keep the last known count, including values bridged from a YouTube WebView.
        })
        .finally(() => {
          inFlight = false;
        });
    };
    // アプリが背面の間は取りに行かない(視聴ページの HTML を丸ごと落として解析するため重い)。
    // 前面に戻ったらすぐ一度取り直す。
    let background = AppState.currentState === 'background';
    const tick = () => {
      if (!background) {
        refresh();
      }
    };
    tick();
    const timer = setInterval(tick, 30000);
    const subscription = AppState.addEventListener('change', state => {
      const wasBackground = background;
      background = state === 'background';
      if (wasBackground && !background) {
        refresh();
      }
    });
    return () => {
      cancelled = true;
      clearInterval(timer);
      subscription.remove();
    };
  }, [active, clearHideTimer, opacity, reveal, stream]);

  if (count == null || count < 0) {
    return null;
  }

  return (
    <Animated.View style={[styles.viewerBadge, {opacity}]} pointerEvents="none">
      <Text style={styles.viewerBadgeIcon}>◇</Text>
      <Text style={styles.viewerBadgeText}>{count}人</Text>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  viewerBadge: {
    position: 'absolute',
    left: 10,
    bottom: 10,
    zIndex: 20,
    elevation: 20,
    minHeight: 28,
    paddingHorizontal: 8,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.62)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    flexDirection: 'row',
    alignItems: 'center',
  },
  viewerBadgeIcon: {
    color: '#fff',
    fontSize: 12,
    marginRight: 5,
  },
  viewerBadgeText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '800',
  },
});
