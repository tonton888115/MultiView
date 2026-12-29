import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {AppState, Text} from 'react-native';
import {NiconicoNativePlayer} from '../players/NiconicoNativePlayer';
import type {AppSettings, StreamItem} from '../types';

// 同じ障害の重複通知は 3 秒の窓でまとめる(sessionRestartDedupeMs)。ただし、作り直した直後の
// 新しいセッションが本当にもう一度失敗した場合まで捨てると、ニコ生はプレイヤーを外したまま
// 再接続が 1 つも残らず、「ニコ生接続中」のまま止まる。

const mockWebViews: Array<{props: any}> = [];
const mockPlayers: Array<{props: any}> = [];

jest.mock('react-native-webview', () => {
  const ReactActual = jest.requireActual('react');
  const WebView = ReactActual.forwardRef((props: any, ref: any) => {
    ReactActual.useImperativeHandle(ref, () => ({injectJavaScript: () => undefined}));
    mockWebViews.push({props});
    return null;
  });
  return {WebView};
});
jest.mock('../DanmakuOverlay', () => ({DanmakuOverlay: () => null}));
jest.mock('../GiftOverlay', () => ({GiftOverlay: () => null}));
jest.mock('../NativeHlsPlayer', () => ({
  NativeHlsPlayer: (props: any) => {
    mockPlayers.push({props});
    return null;
  },
}));

const settings: AppSettings = {
  settingsVersion: 4,
  showChat: false,
  showDanmaku: true,
  showEmotes: true,
  showViewerCount: true,
  playAudio: true,
  autoFollowRaids: false,
  blockWebAds: false,
  youtubePreferIframe: true,
  youtubeStableBuffer: true,
  layoutMode: 'stacked',
  wifiQuality: 'high',
  mobileQuality: 'economy',
  danmakuFontSize: 20,
  danmakuSpeed: 0.13,
  danmakuOpacity: 0.9,
  danmakuMaxLines: 0,
  danmakuMaxLength: 0,
  danmakuEmojiScale: 1,
  niconicoLowLatency: false,
  showGiftEffects: true,
  giftSoundEnabled: true,
  niconicoShowGift: true,
  niconicoShowNicoad: true,
  niconicoShowNotification: true,
  autoEconomyOnManyStreams: true,
  platformOrder: ['kick', 'twitch', 'youtube', 'niconico', 'twitcasting'],
};

const stream: StreamItem = {id: 'niconico:lv123', platform: 'niconico', channel: 'lv123'};
const sessionURL = 'https://live.nicovideo.jp/';

const sessions = () => mockWebViews.filter(view => view.props.source?.uri === sessionURL);
// 視聴セッションを作り直すと、隠し WebView の onMessage(セッションごとに作る関数)が変わる。
const sessionCount = () => new Set(sessions().map(view => view.props.onMessage)).size;

const post = async (payload: object) => {
  const all = sessions();
  await act(async () => {
    all[all.length - 1].props.onMessage({nativeEvent: {url: sessionURL, data: JSON.stringify(payload)}});
  });
};

const playerEvent = async (type: string, message: string) => {
  await act(async () => {
    mockPlayers[mockPlayers.length - 1].props.onPlayerEvent({nativeEvent: {type, message}});
  });
};

const advance = async (ms: number) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
};

let appStateListener: ((state: string) => void) | null = null;
let mounted: TestRenderer.ReactTestRenderer | null = null;

beforeEach(() => {
  jest.useFakeTimers();
  mockWebViews.length = 0;
  mockPlayers.length = 0;
  appStateListener = null;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (state: string) => void) => {
    appStateListener = listener;
    return {remove: () => undefined};
  }) as any);
});

afterEach(async () => {
  const renderer = mounted;
  mounted = null;
  if (renderer) {
    await act(async () => {
      renderer.unmount();
    });
  }
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const startPlaying = async () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <NiconicoNativePlayer stream={stream} settings={settings} streamCount={1} paused={false} muted={false} volume={1} reloadKey={0} />,
    );
  });
  mounted = renderer;
  await post({type: 'niconicoStream', hlsUrl: 'https://example.invalid/first.m3u8', cookies: ''});
  await playerEvent('firstFrame', 'rendered');
  return renderer;
};

const returnToForeground = async () => {
  await act(async () => {
    appStateListener?.('background');
  });
  await act(async () => {
    appStateListener?.('active');
  });
};

const texts = (renderer: TestRenderer.ReactTestRenderer) =>
  renderer.root.findAllByType(Text).map(node => String(node.props.children));

describe('ニコ生の作り直し直後の失敗', () => {
  it('作り直した新しいセッションが 3 秒以内にまた失敗しても、もう一度作り直す', async () => {
    const renderer = await startPlaying();
    await returnToForeground();
    const afterForeground = sessionCount();

    // 新しいセッションがすぐ再生 URL を返し、そのプレイヤーが開けずに失敗する。
    await advance(1_500);
    await post({type: 'niconicoStream', hlsUrl: 'https://example.invalid/second.m3u8', cookies: ''});
    await playerEvent('error', 'Source error');

    await advance(5_000);
    expect(sessionCount()).toBe(afterForeground + 1);

    // 作り直したセッションから再生できる。
    await post({type: 'niconicoStream', hlsUrl: 'https://example.invalid/third.m3u8', cookies: ''});
    expect(texts(renderer)).not.toContain('ニコ生接続中');
  });

  it('同じ障害の重複通知(背面からの復帰とプレイヤーの resume-idle)では 1 回だけ作り直す', async () => {
    await startPlaying();
    const before = sessionCount();
    await returnToForeground();
    await playerEvent('error', 'resume-idle');
    expect(sessionCount()).toBe(before + 1);

    // 新しいセッションの接続に時間がかかっても、重複通知のせいで作り直しを重ねない。
    await advance(10_000);
    expect(sessionCount()).toBe(before + 1);
  });
});
