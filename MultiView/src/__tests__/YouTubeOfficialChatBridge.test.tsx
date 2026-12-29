import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {YouTubeOfficialChatBridge} from '../YouTubeOfficialChatBridge';
import type {StreamItem} from '../types';

function MockWebView(_props: Record<string, unknown>) {
  return null;
}
jest.mock('react-native-webview', () => ({WebView: (props: Record<string, unknown>) => MockWebView(props)}));

const mockResolve = jest.fn<Promise<string | null>, [string]>();
jest.mock('../playback', () => ({
  ...jest.requireActual('../playback'),
  resolveLiveYouTubeVideoID: (raw: string) => mockResolve(raw),
}));

const mockRestoreListeners = new Set<() => void>();
jest.mock('../network', () => ({
  ...jest.requireActual('../network'),
  onNetworkRestored: (listener: () => void) => {
    mockRestoreListeners.add(listener);
    return () => mockRestoreListeners.delete(listener);
  },
}));

// チャンネル(@handle)で追加した YouTube は、公式チャットを読む隠し WebView の前にライブ動画IDを
// 解決する。まだ配信していない・回線が切れていた時に一度失敗すると、その後ずっと公式チャットを
// 開かず(コメント取得側は再試行するのに)、配信が始まっても回線が戻っても公式チャットが使われなかった。
describe('YouTubeOfficialChatBridge', () => {
  const stream: StreamItem = {id: 'youtube:@someone', platform: 'youtube', channel: '@someone'};

  beforeEach(() => {
    jest.useFakeTimers();
    mockResolve.mockReset();
    mockRestoreListeners.clear();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function render() {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<YouTubeOfficialChatBridge stream={stream} onEvent={() => undefined} onStatus={() => undefined} />);
    });
    return renderer;
  }

  const webViews = (renderer: TestRenderer.ReactTestRenderer) =>
    renderer.root.findAll(node => typeof node.props.source === 'object' && typeof node.props.onMessage === 'function');

  it('tries to find the live video again after the channel was not live yet', async () => {
    mockResolve.mockResolvedValueOnce(null).mockResolvedValue('abcdefghijk');
    const renderer = await render();
    expect(webViews(renderer)).toHaveLength(0);

    await act(async () => {
      jest.advanceTimersByTime(60000);
    });
    expect(mockResolve.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(webViews(renderer)).toHaveLength(1);
    expect(webViews(renderer)[0].props.source.uri).toContain('v=abcdefghijk');
    await act(async () => renderer.unmount());
  });

  it('tries again right away when the network comes back', async () => {
    mockResolve.mockRejectedValueOnce(new Error('offline')).mockResolvedValue('abcdefghijk');
    const renderer = await render();
    expect(webViews(renderer)).toHaveLength(0);

    await act(async () => {
      mockRestoreListeners.forEach(listener => listener());
    });
    expect(webViews(renderer)).toHaveLength(1);
    await act(async () => renderer.unmount());
  });

  it('opens the chat page again after it failed to load', async () => {
    mockResolve.mockResolvedValue('abcdefghijk');
    const renderer = await render();
    const first = webViews(renderer)[0];
    expect(first).toBeDefined();

    await act(async () => {
      first.props.onError({nativeEvent: {description: 'net::ERR_INTERNET_DISCONNECTED'}});
    });
    await act(async () => {
      jest.advanceTimersByTime(60000);
    });
    const second = webViews(renderer)[0];
    expect(second).toBeDefined();
    // 作り直した(別のインスタンス)ことを確かめる。同じ WebView のままだとエラーページのまま。
    expect(second).not.toBe(first);
    await act(async () => renderer.unmount());
  });

  it('stops retrying after unmount', async () => {
    mockResolve.mockResolvedValue(null);
    const renderer = await render();
    await act(async () => renderer.unmount());
    const calls = mockResolve.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(600000);
    });
    expect(mockResolve.mock.calls.length).toBe(calls);
    expect(mockRestoreListeners.size).toBe(0);
  });
});
