import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {TextInput, TouchableOpacity} from 'react-native';
import {defaultAuthState, type AuthState} from '../auth';
import type {AppSettings, NiconicoCommentSender, StreamItem} from '../types';

// 視聴タブのセルのコメント入力でも、拡大画面(FocusModal)と同じく、送信が終わる前に
// 送信ボタンをもう一度押す(またはキーボードの送信のあとにボタンを押す)と、同じコメントを
// 2回送ってはいけない。

const mockPostStreamComment = jest.fn();
let mockNiconicoBridge: ((send: NiconicoCommentSender | null) => void) | undefined;

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
  removeItem: jest.fn(() => Promise.resolve()),
}));
jest.mock('react-native-webview', () => ({WebView: () => null}));
jest.mock('react-native-safe-area-context', () => ({SafeAreaView: ({children}: {children: unknown}) => children}));
jest.mock('../players/StreamPlayer', () => ({
  StreamPlayer: (props: {onNiconicoCommentBridge?: (send: NiconicoCommentSender | null) => void}) => {
    mockNiconicoBridge = props.onNiconicoCommentBridge;
    return null;
  },
}));
jest.mock('../auth', () => {
  const actual = jest.requireActual('../auth');
  return {...actual, postStreamComment: (...args: unknown[]) => mockPostStreamComment(...args)};
});

// eslint-disable-next-line @typescript-eslint/no-var-requires
const {StreamCell} = require('../../App');

const settings: AppSettings = {
  settingsVersion: 4,
  showChat: false,
  showDanmaku: true,
  showEmotes: true,
  showViewerCount: false,
  playAudio: true,
  autoFollowRaids: false,
  blockWebAds: true,
  youtubePreferIframe: false,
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

let mounted: TestRenderer.ReactTestRenderer | null = null;

function renderCell(stream: StreamItem) {
  const onAuth = jest.fn((next: AuthState) => Promise.resolve(next));
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <StreamCell
        viewingActive
        obscured={false}
        stream={stream}
        settings={settings}
        streamCount={1}
        volume={1}
        paused={false}
        muted={false}
        reloadKey={0}
        index={0}
        count={1}
        columns={1}
        onFocus={() => undefined}
        onReload={() => undefined}
        onMove={() => undefined}
        onRemove={() => undefined}
        onVolume={() => undefined}
        auth={defaultAuthState}
        onAuth={onAuth}
        viewMode={false}
      />,
    );
  });
  mounted = renderer;
  const openComment = renderer.root
    .findAllByType(TouchableOpacity)
    .find(node => node.props.accessibilityLabel === 'コメント入力');
  act(() => {
    openComment!.props.onPress();
  });
  act(() => {
    renderer.root.findByType(TextInput).props.onChangeText('こんにちは');
  });
  const pressSend = () => {
    const send = renderer.root
      .findAllByType(TouchableOpacity)
      .find(node => node.findAllByProps({children: '送信'}).length > 0);
    act(() => {
      send!.props.onPress();
    });
  };
  const submitFromKeyboard = () => {
    act(() => {
      renderer.root.findByType(TextInput).props.onSubmitEditing();
    });
  };
  return {renderer, pressSend, submitFromKeyboard};
}

beforeEach(() => {
  jest.useFakeTimers();
  mockPostStreamComment.mockReset();
  mockNiconicoBridge = undefined;
});

afterEach(() => {
  const renderer = mounted;
  mounted = null;
  if (renderer) {
    act(() => renderer.unmount());
  }
  jest.useRealTimers();
});

test('API で送信中に送信ボタンをもう一度押しても、2回目は送らない', async () => {
  let resolvePost!: (auth: AuthState) => void;
  mockPostStreamComment.mockImplementation(
    () => new Promise<AuthState>(resolve => {
      resolvePost = resolve;
    }),
  );
  const {renderer, pressSend, submitFromKeyboard} = renderCell({id: 'twitch:abc', platform: 'twitch', channel: 'abc'});

  submitFromKeyboard();
  pressSend();
  expect(mockPostStreamComment).toHaveBeenCalledTimes(1);

  await act(async () => {
    resolvePost(defaultAuthState);
  });
  // 送り終わったら、次のコメントはまた送れる。
  act(() => {
    renderer.root.findByType(TextInput).props.onChangeText('2回目');
  });
  pressSend();
  expect(mockPostStreamComment).toHaveBeenCalledTimes(2);
});

test('ニコ生で送信中に送信ボタンをもう一度押しても、2回目は送らない', async () => {
  const {renderer, pressSend} = renderCell({id: 'niconico:lv1', platform: 'niconico', channel: 'lv1'});
  let resolveSend!: () => void;
  const send = jest.fn(() => new Promise<void>(resolve => {
    resolveSend = resolve;
  }));
  act(() => {
    mockNiconicoBridge?.(send);
  });

  pressSend();
  pressSend();
  expect(send).toHaveBeenCalledTimes(1);

  await act(async () => {
    resolveSend();
  });
  act(() => {
    renderer.root.findByType(TextInput).props.onChangeText('2回目');
  });
  pressSend();
  expect(send).toHaveBeenCalledTimes(2);
});
