import {startChatClient} from '../chat';
import type {AppSettings, StreamItem} from '../types';

const mockRestoreListeners = new Set<() => void>();
jest.mock('../network', () => ({
  ...jest.requireActual('../network'),
  onNetworkRestored: (listener: () => void) => {
    mockRestoreListeners.add(listener);
    return () => mockRestoreListeners.delete(listener);
  },
}));

type Handler = ((event?: any) => void) | null;

class FakeSocket {
  static instances: FakeSocket[] = [];
  static failing = false;
  onopen: Handler = null;
  onmessage: Handler = null;
  onerror: Handler = null;
  onclose: Handler = null;
  closed = false;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
    if (FakeSocket.failing) {
      // 回線が無いと、開こうとしたソケットはすぐ閉じる。
      setTimeout(() => this.serverClose(), 0);
    }
  }
  send(_data: string) {}
  close() {
    this.serverClose();
  }
  serverClose() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.onclose?.({});
  }
}

const settings = {showDanmaku: true} as AppSettings;
const fiveMinutes = 5 * 60_000;

function stream(platform: StreamItem['platform'], channel: string): StreamItem {
  return {id: `${platform}:${channel}`, platform, channel} as StreamItem;
}

async function advance(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
    await jest.advanceTimersByTimeAsync(1000);
  }
}

function networkRestored() {
  mockRestoreListeners.forEach(listener => listener());
}

// 回線が切れている間、コメントの再接続は失敗のたびに待ち時間を倍にする(上限 60 秒)。
// 回線が戻ったら、伸びた待ち時間を待たずにすぐ繋ぎ直す(プレイヤーと同じく)。
describe('chat reconnects as soon as the network comes back', () => {
  const realFetch = globalThis.fetch;
  const realWebSocket = (globalThis as any).WebSocket;

  beforeEach(() => {
    jest.useFakeTimers();
    mockRestoreListeners.clear();
    FakeSocket.instances = [];
    FakeSocket.failing = true;
    (globalThis as any).WebSocket = FakeSocket;
  });

  afterEach(() => {
    jest.useRealTimers();
    globalThis.fetch = realFetch;
    (globalThis as any).WebSocket = realWebSocket;
  });

  it('Twitch', async () => {
    const client = startChatClient(stream('twitch', 'somechannel'), settings, () => undefined, () => undefined);
    await advance(fiveMinutes);
    FakeSocket.failing = false;
    const before = FakeSocket.instances.length;
    networkRestored();
    await advance(1000);
    expect(FakeSocket.instances.length).toBe(before + 1);

    // 繋がっている間に回線の復帰を受けても、二重に繋がない。
    networkRestored();
    await advance(1000);
    expect(FakeSocket.instances.length).toBe(before + 1);
    client.stop();
    expect(mockRestoreListeners.size).toBe(0);
  });

  it('Kick', async () => {
    const fetchMock = jest.fn(async () => {
      throw new Error('network down');
    });
    globalThis.fetch = fetchMock as any;
    const client = startChatClient(stream('kick', 'somechannel'), settings, () => undefined, () => undefined);
    await advance(fiveMinutes);
    const before = fetchMock.mock.calls.length;
    networkRestored();
    await advance(1000);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(before);
    client.stop();
    expect(mockRestoreListeners.size).toBe(0);
  });

  it('TwitCasting', async () => {
    const fetchMock = jest.fn(async () => {
      throw new Error('network down');
    });
    globalThis.fetch = fetchMock as any;
    const client = startChatClient(stream('twitcasting', 'someone'), settings, () => undefined, () => undefined);
    await advance(fiveMinutes);
    const before = fetchMock.mock.calls.length;
    networkRestored();
    await advance(1000);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(before);
    client.stop();
    expect(mockRestoreListeners.size).toBe(0);
  });

  it('YouTube', async () => {
    const fetchMock = jest.fn(async () => {
      throw new Error('network down');
    });
    globalThis.fetch = fetchMock as any;
    const client = startChatClient(stream('youtube', 'dQw4w9WgXcQ'), settings, () => undefined, () => undefined);
    await advance(fiveMinutes);
    const before = fetchMock.mock.calls.length;
    networkRestored();
    await advance(1000);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(before);
    client.stop();
    expect(mockRestoreListeners.size).toBe(0);
  });

  it('does not restart a client that is stopped', async () => {
    const client = startChatClient(stream('twitch', 'somechannel'), settings, () => undefined, () => undefined);
    await advance(10_000);
    client.stop();
    const before = FakeSocket.instances.length;
    networkRestored();
    await advance(1000);
    expect(FakeSocket.instances.length).toBe(before);
  });
});
