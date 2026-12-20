import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {DanmakuOverlay, prepareComment} from '../DanmakuOverlay';
import {DanmakuMetrics} from '../danmakuEngine';
import type {AppSettings, StreamItem} from '../types';

const mockStop = jest.fn();
const mockStartChatClient = jest.fn((..._args: unknown[]) => ({stop: mockStop}));

jest.mock('../chat', () => ({
  startChatClient: (...args: unknown[]) => mockStartChatClient(...args),
  markYouTubeOfficialChatActive: () => undefined,
}));
jest.mock('../YouTubeOfficialChatBridge', () => ({
  YouTubeOfficialChatBridge: () => null,
}));
jest.mock('../giftEvents', () => ({
  giftEventFromChatEvent: () => null,
  publishGiftEvent: jest.fn(),
}));

const stream: StreamItem = {id: 'twitch:test', platform: 'twitch', channel: 'test'};
const settings: AppSettings = {
  settingsVersion: 4,
  showChat: false,
  showDanmaku: true,
  showEmotes: true,
  showViewerCount: true,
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

describe('DanmakuOverlay lifecycle', () => {
  beforeEach(() => {
    mockStartChatClient.mockClear();
    mockStop.mockClear();
  });

  it('keeps the official chat client running when only the focused chat pane is hidden', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<DanmakuOverlay stream={stream} settings={settings} />);
    });
    expect(mockStartChatClient).toHaveBeenCalledTimes(1);

    const layoutViews = renderer.root.findAll(node => typeof node.props.onLayout === 'function');
    const layoutView = layoutViews[0];
    expect(layoutView).toBeDefined();
    await act(async () => {
      layoutView!.props.onLayout({nativeEvent: {layout: {width: 960, height: 540}}});
    });
    expect(mockStartChatClient).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.update(
        <DanmakuOverlay stream={stream} settings={{...settings, showChat: true}} />,
      );
    });
    expect(mockStartChatClient).toHaveBeenCalledTimes(1);

    await act(async () => renderer.unmount());
    expect(mockStop).toHaveBeenCalledTimes(1);
  });

  it('does not connect when danmaku itself is disabled', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <DanmakuOverlay stream={stream} settings={{...settings, showDanmaku: false}} />,
      );
    });
    expect(mockStartChatClient).not.toHaveBeenCalled();
    expect(renderer.toJSON()).toBeNull();
    await act(async () => renderer.unmount());
  });

  it('stops and restarts the chat client when danmaku is toggled off and on', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<DanmakuOverlay stream={stream} settings={settings} />);
    });
    expect(mockStartChatClient).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.update(
        <DanmakuOverlay stream={stream} settings={{...settings, showDanmaku: false}} />,
      );
    });
    expect(renderer.toJSON()).toBeNull();
    expect(mockStop).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.update(<DanmakuOverlay stream={stream} settings={settings} />);
    });
    expect(mockStartChatClient).toHaveBeenCalledTimes(2);
    expect(renderer.toJSON()).not.toBeNull();

    await act(async () => renderer.unmount());
    expect(mockStop).toHaveBeenCalledTimes(2);
  });

  it('drops events while the viewing tab is inactive and resumes fresh on return', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <DanmakuOverlay stream={stream} settings={settings} active={false} />,
      );
    });
    // 非表示中でも chat client は維持される(切断/再接続を繰り返さない)。
    expect(mockStartChatClient).toHaveBeenCalledTimes(1);
    jest.useFakeTimers();
    try {
      const layoutView = renderer.root.findAll(node => typeof node.props.onLayout === 'function')[0];
      act(() => {
        layoutView.props.onLayout({nativeEvent: {layout: {width: 750, height: 410}}});
      });
      const onEvent = mockStartChatClient.mock.calls[0][2] as (event: {
        id: string;
        platform: 'twitch';
        text: string;
        tokens: Array<{kind: 'text'; text: string}>;
        createdAt: number;
      }) => void;
      act(() => {
        onEvent({
          id: 'hidden',
          platform: 'twitch',
          text: 'hidden text',
          tokens: [{kind: 'text', text: 'hidden text'}],
          createdAt: Date.now(),
        });
        jest.advanceTimersByTime(20);
      });
      expect(renderer.root.findAll(node => node.props.children === 'hidden text')).toHaveLength(0);

      act(() => {
        renderer.update(<DanmakuOverlay stream={stream} settings={settings} active />);
      });
      act(() => {
        onEvent({
          id: 'resumed',
          platform: 'twitch',
          text: 'resumed text',
          tokens: [{kind: 'text', text: 'resumed text'}],
          createdAt: Date.now(),
        });
        // 既存テストと同じ 20ms: drain(16ms) 後かつモック環境の即時アニメ完了に伴う
        // 除去タイマー(+16ms)より前に表示を観測する。
        jest.advanceTimersByTime(20);
      });
      // 復帰後は新規イベントから描画を再開し、非表示中のイベントは復活しない。
      expect(renderer.root.findAll(node => node.props.children === 'resumed text')).not.toHaveLength(0);
      expect(renderer.root.findAll(node => node.props.children === 'hidden text')).toHaveLength(0);
      expect(mockStop).not.toHaveBeenCalled();
    } finally {
      act(() => renderer.unmount());
      jest.runOnlyPendingTimers();
      jest.useRealTimers();
    }
  });

  it('clears in-flight comments when Fold geometry changes', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<DanmakuOverlay stream={stream} settings={settings} />);
    });
    jest.useFakeTimers();
    try {
      const layoutView = renderer.root.findAll(node => typeof node.props.onLayout === 'function')[0];
      act(() => {
        layoutView.props.onLayout({nativeEvent: {layout: {width: 750, height: 410}}});
      });
      const onEvent = mockStartChatClient.mock.calls[0][2] as (event: {
        id: string;
        platform: 'twitch';
        text: string;
        tokens: Array<{kind: 'text'; text: string}>;
        createdAt: number;
      }) => void;
      act(() => {
        onEvent({
          id: 'before-fold',
          platform: 'twitch',
          text: 'before fold',
          tokens: [{kind: 'text', text: 'before fold'}],
          createdAt: Date.now(),
        });
        jest.advanceTimersByTime(20);
      });
      expect(renderer.root.findAll(node => node.props.children === 'before fold')).not.toHaveLength(0);

      act(() => {
        layoutView.props.onLayout({nativeEvent: {layout: {width: 340, height: 185}}});
      });
      expect(renderer.root.findAll(node => node.props.children === 'before fold')).toHaveLength(0);
    } finally {
      if (renderer) {
        act(() => renderer.unmount());
      }
      jest.runOnlyPendingTimers();
      jest.useRealTimers();
    }
  });
});

describe('danmaku comment preparation (iOS parity)', () => {
  const metrics = DanmakuMetrics.fromSettings({width: 640, height: 360}, 20, 0.13, 0);
  const base = {id: 'a', platform: 'niconico' as const, createdAt: 0};

  it('uses the official line height and font size', () => {
    const prepared = prepareComment({...base, text: 'abc', tokens: [{kind: 'text', text: 'abc'}]}, settings, metrics)!;
    expect(prepared.appearance.fontSize).toBe(25);
    expect(prepared.boxHeight).toBeCloseTo(360 / 11.3);
    expect(prepared.position).toBe('flow');
  });

  it('removes emoji when emoji are off and drops emoji-only comments', () => {
    const tokens = [{kind: 'text' as const, text: 'hi '}, {kind: 'image' as const, url: 'https://example.com/e.png', alt: 'e'}];
    const off = {...settings, showEmotes: false};
    expect(prepareComment({...base, text: 'hi e', tokens}, off, metrics)!.tokens).toEqual([{kind: 'text', text: 'hi '}]);
    expect(prepareComment({...base, text: 'e', tokens: [tokens[1]]}, off, metrics)).toBeNull();
  });

  it('makes emoji comments taller when the emoji scale is above 1', () => {
    const tokens = [{kind: 'image' as const, url: 'https://example.com/e.png', alt: 'e'}];
    const prepared = prepareComment({...base, text: 'e', tokens}, {...settings, danmakuEmojiScale: 1.5}, metrics)!;
    expect(prepared.boxHeight).toBeCloseTo((360 / 11.3) * 1.5);
  });

  it('applies niconico commands and shrinks wide fixed comments to fit', () => {
    const long = 'あ'.repeat(60);
    const prepared = prepareComment(
      {...base, text: long, tokens: [{kind: 'text', text: long}], style: {position: 'top', size: 'big', color: '#ff0000', translucent: true}},
      settings,
      metrics,
    )!;
    expect(prepared.position).toBe('top');
    expect(prepared.width).toBeLessThanOrEqual(641);
    expect(prepared.appearance.textColor).toBe('#ff0000');
    expect(prepared.appearance.opacity).toBeCloseTo(0.45);
  });

  it('respects the max length setting', () => {
    expect(prepareComment({...base, text: 'abcdef', tokens: [{kind: 'text', text: 'abcdef'}]}, {...settings, danmakuMaxLength: 5}, metrics)).toBeNull();
  });
});
