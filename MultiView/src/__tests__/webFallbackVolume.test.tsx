// 注入スクリプト(文字列)を実際に評価して確かめるため、Function コンストラクタを使う。
/* eslint-disable no-new-func */
import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {webFallbackScript} from '../webInject';
import {NiconicoNativePlayer} from '../players/NiconicoNativePlayer';
import {StreamPlayer} from '../players/StreamPlayer';
import {TwitcastingNativePlayer} from '../players/TwitcastingNativePlayer';
import type {AppSettings, StreamItem} from '../types';

// 公式ページ(Web)や YouTube iframe で再生している間も、アプリの音量・ミュートを効かせる。

type FakeWebView = {props: any; inject: jest.Mock};
const mockWebViews = new Map<string, FakeWebView>();

jest.mock('react-native-webview', () => {
  const ReactActual = jest.requireActual('react');
  const WebView = ReactActual.forwardRef((props: any, ref: any) => {
    const inject = ReactActual.useRef(jest.fn()).current;
    ReactActual.useImperativeHandle(ref, () => ({injectJavaScript: inject}));
    // 隠しセッションと公式ページが同じ URL を開くこともあるので、ページの方には ':page' を付ける。
    const name = `${props.source?.uri ?? 'html'}${props.onShouldStartLoadWithRequest ? ':page' : ''}`;
    mockWebViews.set(name, {props, inject});
    return null;
  });
  return {WebView};
});
jest.mock('../DanmakuOverlay', () => ({DanmakuOverlay: () => null}));
jest.mock('../GiftOverlay', () => ({GiftOverlay: () => null}));
jest.mock('../NativeHlsPlayer', () => ({NativeHlsPlayer: () => null}));
jest.mock('../playback', () => ({
  ...jest.requireActual('../playback'),
  resolvePlaybackSource: jest.fn(async () => ({kind: 'youtube-iframe', videoId: 'abcdefghijk', label: 'YouTube iframe'})),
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

const lastCommand = (view: FakeWebView | undefined) => {
  const calls = view?.inject.mock.calls ?? [];
  return calls.length > 0 ? String(calls[calls.length - 1][0]) : null;
};

let mounted: TestRenderer.ReactTestRenderer | null = null;

beforeEach(() => {
  mockWebViews.clear();
});

// 失敗したときもタイマー(再接続の見張りなど)を残さない。
afterEach(async () => {
  const renderer = mounted;
  mounted = null;
  if (renderer) {
    await act(async () => {
      renderer.unmount();
    });
  }
});

describe('webFallbackScript の音量', () => {
  type Media = {muted: boolean; volume: number; setAttribute: () => void; style: {setProperty: () => void}; play: () => void};
  const makeMedia = (): Media => ({muted: false, volume: 1, setAttribute: () => undefined, style: {setProperty: () => undefined}, play: () => undefined});

  it('アプリが指定した音量を、ページが後から作った映像にも当てる', () => {
    jest.useFakeTimers();
    try {
      const media: Media[] = [makeMedia()];
      const observers: Array<() => void> = [];
      const fakeWindow: Record<string, unknown> = {};
      const fakeDocument = {
        documentElement: {style: {setProperty: () => undefined}},
        body: null,
        querySelector: () => null,
        querySelectorAll: (selector: string) => (/video|audio/.test(selector) ? media.slice() : []),
      };
      class FakeMutationObserver {
        constructor(callback: () => void) {
          observers.push(callback);
        }
        observe() {}
      }
      new Function('window', 'document', 'MutationObserver', webFallbackScript(false, 'twitcasting'))(
        fakeWindow,
        fakeDocument,
        FakeMutationObserver,
      );
      (fakeWindow.mvSetVolume as (value: number) => void)(0);
      expect(media[0].muted).toBe(true);

      // ツイキャスなどのプレイヤーは、読み込みの後で video を作る。
      media.push(makeMedia());
      observers.forEach(callback => callback());
      jest.advanceTimersByTime(600);
      expect(media[1].muted).toBe(true);
      expect(media[1].volume).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('Web で再生している間の音量・ミュート', () => {
  it('ニコ生の公式ページでの再生にも、ミュートと音量を送る(ページの読み込みのたびにも)', async () => {
    const stream: StreamItem = {id: 'niconico:lv123', platform: 'niconico', channel: 'lv123'};
    const render = (muted: boolean, volume: number) => (
      <NiconicoNativePlayer stream={stream} settings={settings} streamCount={1} paused={false} muted={muted} volume={volume} reloadKey={0} />
    );
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(render(true, 0.8));
    });
    mounted = renderer;
    const session = mockWebViews.get('https://live.nicovideo.jp/');
    expect(session).toBeDefined();
    // 会員限定などでネイティブ再生できず、公式ページで再生する。
    await act(async () => {
      session!.props.onMessage({
        nativeEvent: {url: 'https://live.nicovideo.jp/', data: JSON.stringify({type: 'niconicoNativeBlocked', message: '会員限定'})},
      });
    });
    const page = mockWebViews.get('https://live.nicovideo.jp/watch/lv123:page');
    expect(page).toBeDefined();
    // WebView を作った直後の命令は、読み込み後のページへは届かない。読み込み後に送り直す。
    page!.inject.mockClear();
    await act(async () => {
      page!.props.onLoadEnd?.();
    });
    expect(lastCommand(page)).toContain('window.mvSetVolume(0)');

    await act(async () => {
      renderer.update(render(false, 0.4));
    });
    expect(lastCommand(mockWebViews.get('https://live.nicovideo.jp/watch/lv123:page'))).toContain('window.mvSetVolume(0.4)');
  });

  it('YouTube iframe の再生へ、ページの読み込み後にも音量を送り直す', async () => {
    const stream: StreamItem = {id: 'youtube:abcdefghijk', platform: 'youtube', channel: 'abcdefghijk'};
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <StreamPlayer stream={stream} settings={settings} streamCount={1} paused={false} muted={false} volume={0.6} reloadKey={0} />,
      );
    });
    mounted = renderer;
    const page = mockWebViews.get('html');
    expect(page).toBeDefined();
    // iframe のページは音を消して始まり、mvSetVolume が届くまで無音のまま。
    page!.inject.mockClear();
    await act(async () => {
      page!.props.onLoadEnd?.();
    });
    expect(lastCommand(page)).toContain('window.mvSetVolume(0.6)');
  });

  it('ツイキャスの公式ページでの再生にも、ミュートを送る', async () => {
    jest.useFakeTimers();
    try {
      const stream: StreamItem = {id: 'twitcasting:someone', platform: 'twitcasting', channel: 'someone'};
      let renderer!: TestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = TestRenderer.create(
          <TwitcastingNativePlayer stream={stream} settings={settings} streamCount={1} paused={false} muted volume={1} reloadKey={0} />,
        );
      });
      mounted = renderer;
      // 再生情報を3回続けて取れないと、公式ページで再生する。
      const fail = async () => {
        await act(async () => {
          mockWebViews.get('https://twitcasting.tv/someone')!.props.onMessage({
            nativeEvent: {url: 'https://twitcasting.tv/someone', data: JSON.stringify({type: 'twitcastingError', message: 'x'})},
          });
        });
      };
      await fail();
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });
      await fail();
      await act(async () => {
        jest.advanceTimersByTime(2000);
      });
      await fail();
      const page = mockWebViews.get('https://twitcasting.tv/someone:page');
      expect(page).toBeDefined();
      page!.inject.mockClear();
      await act(async () => {
        page!.props.onLoadEnd?.();
      });
      expect(lastCommand(page)).toContain('window.mvSetVolume(0)');
    } finally {
      jest.useRealTimers();
    }
  });
});
