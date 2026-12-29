import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {Text} from 'react-native';
import {NiconicoNativePlayer} from '../players/NiconicoNativePlayer';
import type {AppSettings, StreamItem} from '../types';

// 番組の終了(または公式ページでしか見られない番組)を受け取ったあとは、自動では作り直さない。
// 終了の直前に映像が止まって(buffering)いても、その時に仕掛けた停止の見張りが後から発火して
// 視聴セッションを作り直してはいけない(終了の表示が消えて「接続中」に戻る)。

type FakeWebView = {props: any};
const mockWebViews: FakeWebView[] = [];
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

const lastSession = () => {
  const sessions = mockWebViews.filter(view => view.props.source?.uri === sessionURL);
  return sessions[sessions.length - 1];
};
// 視聴セッションを作り直すと、隠し WebView の onMessage(セッションごとに作る関数)が変わる。
const sessionCount = () => new Set(
  mockWebViews.filter(view => view.props.source?.uri === sessionURL).map(view => view.props.onMessage),
).size;

const post = async (payload: object) => {
  await act(async () => {
    lastSession().props.onMessage({nativeEvent: {url: sessionURL, data: JSON.stringify(payload)}});
  });
};

const playerEvent = async (type: string, message: string) => {
  await act(async () => {
    mockPlayers[mockPlayers.length - 1].props.onPlayerEvent({nativeEvent: {type, message}});
  });
};

const texts = (renderer: TestRenderer.ReactTestRenderer) =>
  renderer.root.findAllByType(Text).map(node => String(node.props.children));

let mounted: TestRenderer.ReactTestRenderer | null = null;

beforeEach(() => {
  jest.useFakeTimers();
  mockWebViews.length = 0;
  mockPlayers.length = 0;
});

afterEach(async () => {
  const renderer = mounted;
  mounted = null;
  if (renderer) {
    await act(async () => {
      renderer.unmount();
    });
  }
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
  await post({type: 'niconicoStream', hlsUrl: 'https://example.invalid/master.m3u8', cookies: ''});
  expect(mockPlayers.length).toBeGreaterThan(0);
  await playerEvent('firstFrame', 'rendered');
  await playerEvent('status', 'playing');
  // 配信が止まり、映像が読み込み待ちになる(停止の見張りが始まる)。
  await playerEvent('status', 'buffering');
  return renderer;
};

describe('ニコ生の番組終了のあと', () => {
  it('止まっていた映像の見張りが後から発火しても、終了の表示のまま作り直さない', async () => {
    const renderer = await startPlaying();
    await post({type: 'niconicoEnded', message: '番組が終了しました'});
    expect(texts(renderer)).toContain('番組が終了しました\n自動では閉じません');
    const sessionsBefore = sessionCount();

    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });

    expect(texts(renderer)).toContain('番組が終了しました\n自動では閉じません');
    expect(texts(renderer)).not.toContain('ニコ生接続中');
    expect(sessionCount()).toBe(sessionsBefore);
  });

  it('公式ページでの再生に切り替えたあとも、見張りの発火で公式ページを作り直さない', async () => {
    const renderer = await startPlaying();
    await post({type: 'niconicoNativeBlocked', message: '会員限定'});
    const pages = () => mockWebViews.filter(view => view.props.source?.uri === 'https://live.nicovideo.jp/watch/lv123');
    expect(pages().length).toBeGreaterThan(0);

    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });

    expect(texts(renderer)).not.toContain('ニコ生接続中');
    // 公式ページは描き続けている(最後の描画が公式ページ)。
    const lastRendered = mockWebViews[mockWebViews.length - 1];
    expect(lastRendered.props.source?.uri).toBe('https://live.nicovideo.jp/watch/lv123');
  });
});
