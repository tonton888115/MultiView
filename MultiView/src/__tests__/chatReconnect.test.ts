import {startChatClient} from '../chat';
import type {AppSettings, StreamItem} from '../types';

type Handler = ((event?: any) => void) | null;

class FakeSocket {
  static instances: FakeSocket[] = [];
  static openBeforeClose = false;
  static autoClose = false;
  onopen: Handler = null;
  onmessage: Handler = null;
  onerror: Handler = null;
  onclose: Handler = null;
  sent: string[] = [];
  closed = false;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
    if (FakeSocket.autoClose) {
      // Server accepts the TCP/TLS connection and closes it straight away.
      setTimeout(() => {
        if (FakeSocket.openBeforeClose) {
          this.onopen?.({});
        }
        this.serverClose();
      }, 0);
    }
  }
  send(data: string) {
    this.sent.push(data);
  }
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
const tenMinutes = 10 * 60_000;

function stream(platform: StreamItem['platform'], channel: string): StreamItem {
  return {id: `${platform}:${channel}`, platform, channel} as StreamItem;
}

async function advance(ms: number) {
  // Step in 1s slices so promise continuations between timers run.
  for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
    await jest.advanceTimersByTimeAsync(1000);
  }
}

describe('chat reconnect loops back off instead of hammering a dead endpoint', () => {
  const realFetch = globalThis.fetch;
  const realWebSocket = (globalThis as any).WebSocket;

  beforeEach(() => {
    jest.useFakeTimers();
    FakeSocket.instances = [];
    FakeSocket.autoClose = false;
    FakeSocket.openBeforeClose = false;
    (globalThis as any).WebSocket = FakeSocket;
  });

  afterEach(() => {
    jest.useRealTimers();
    globalThis.fetch = realFetch;
    (globalThis as any).WebSocket = realWebSocket;
  });

  it('Kick: a channel that 404s is not re-fetched every 5s forever', async () => {
    const fetchMock = jest.fn(async () => ({ok: false, status: 404, json: async () => ({})}));
    globalThis.fetch = fetchMock as any;
    const client = startChatClient(stream('kick', 'no-such-channel'), settings, () => undefined, () => undefined);
    await advance(tenMinutes);
    client.stop();
    // Fixed 5s retry = ~120 requests in 10 minutes.
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(20);
  });

  it('TwitCasting: an unresolvable channel is not re-fetched every 5s forever', async () => {
    const fetchMock = jest.fn(async () => {
      throw new Error('network down');
    });
    globalThis.fetch = fetchMock as any;
    const client = startChatClient(stream('twitcasting', 'offline_user'), settings, () => undefined, () => undefined);
    await advance(tenMinutes);
    client.stop();
    // Each attempt fetches streamserver.php and then the whole watch page HTML.
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(40);
  });

  it('TwitCasting: sockets that open and close at once still back off', async () => {
    FakeSocket.autoClose = true;
    FakeSocket.openBeforeClose = true;
    globalThis.fetch = jest.fn(async (url: string) => ({
      json: async () => (String(url).includes('streamserver') ? {movie: {id: '123'}} : {url: 'wss://example.test/ws'}),
      text: async () => '',
    })) as any;
    const client = startChatClient(stream('twitcasting', 'someone'), settings, () => undefined, () => undefined);
    await advance(tenMinutes);
    client.stop();
    // Fixed 5s retry = ~120 sockets in 10 minutes.
    expect(FakeSocket.instances.length).toBeLessThanOrEqual(20);
  });

  it('Twitch: a socket that keeps closing is not reopened every 3s forever', async () => {
    FakeSocket.autoClose = true;
    const client = startChatClient(stream('twitch', 'somechannel'), settings, () => undefined, () => undefined);
    await advance(tenMinutes);
    client.stop();
    // Fixed 3s retry = ~200 sockets in 10 minutes.
    expect(FakeSocket.instances.length).toBeLessThanOrEqual(20);
  });

  it('Twitch: backoff resets after a connection that actually delivered chat', async () => {
    const client = startChatClient(stream('twitch', 'somechannel'), settings, () => undefined, () => undefined);
    for (let i = 0; i < 5; i += 1) {
      const socket = FakeSocket.instances[FakeSocket.instances.length - 1];
      socket.serverClose();
      await advance(120_000);
    }
    const healthy = FakeSocket.instances[FakeSocket.instances.length - 1];
    healthy.onopen?.();
    healthy.onmessage?.({data: ':tmi.twitch.tv 001 justinfan :Welcome\r\n'});
    const before = FakeSocket.instances.length;
    healthy.serverClose();
    await advance(5_000);
    client.stop();
    expect(FakeSocket.instances.length).toBe(before + 1);
  });

  it('YouTube: a video with no live chat is not re-scraped every 5s forever', async () => {
    const fetchMock = jest.fn(async () => ({ok: true, status: 200, text: async () => '<html>no chat here</html>', json: async () => ({})}));
    globalThis.fetch = fetchMock as any;
    const client = startChatClient(stream('youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'), settings, () => undefined, () => undefined);
    await advance(tenMinutes);
    client.stop();
    // Each attempt downloads live_chat and watch HTML (2 requests): fixed 5s = ~240.
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(40);
  });

  it('YouTube: an ended chat is re-initialised with backoff instead of re-polling the stale continuation', async () => {
    const liveChatHTML = '<script>ytcfg.set({"INNERTUBE_API_KEY":"key"});</script>"continuation":"C1"';
    const posted: string[] = [];
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('https://www.youtube.com/youtubei/v1/live_chat/get_live_chat')) {
        const continuation = JSON.parse(String(init?.body)).continuation;
        posted.push(continuation);
        // 1 回目はコメントと次の continuation、終了後は continuation の無い応答(配信終了)。
        const json = continuation === 'C1'
          ? {continuationContents: {liveChatContinuation: {
            continuations: [{invalidationContinuationData: {continuation: 'C2', timeoutMs: 1000}}],
            actions: [{addChatItemAction: {item: {liveChatTextMessageRenderer: {id: 'm1', message: {simpleText: 'hi'}}}}}],
          }}}
          : {continuationContents: {liveChatContinuation: {actions: []}}};
        return {ok: true, status: 200, json: async () => json, text: async () => ''};
      }
      return {ok: true, status: 200, text: async () => liveChatHTML, json: async () => ({})};
    });
    globalThis.fetch = fetchMock as any;
    const received: string[] = [];
    const client = startChatClient(
      stream('youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
      settings,
      event => received.push(event.id),
      () => undefined,
    );
    await advance(tenMinutes);
    client.stop();
    expect(received).toEqual(['m1']);
    // 終わった後に古い continuation(C2)を続けて投げない。毎回、初期化(C1 の取り直し)からやり直す。
    // 以前は C2 を 1.6 秒おきに投げ続けた(10 分で約 370 回)。
    expect(posted.length).toBeGreaterThan(2);
    posted.forEach((value, index) => {
      expect(value).toBe(index % 2 === 0 ? 'C1' : 'C2');
    });
    // 初期化からやり直すたびに間隔が延びる(固定 3.5 秒なら 10 分で数百回)。
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(40);
  });

  it('YouTube: an ended chat that first returns a few continuation pages still backs off', async () => {
    const liveChatHTML = '<script>ytcfg.set({"INNERTUBE_API_KEY":"key"});</script>"continuation":"C1"';
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('https://www.youtube.com/youtubei/v1/live_chat/get_live_chat')) {
        const continuation = JSON.parse(String(init?.body)).continuation as string;
        // 初期化のたびに C1 → C2 → C3 と続きのあるページが 2 つ返り、C3 で終わる(コメントは無い)。
        const json = continuation === 'C3'
          ? {continuationContents: {liveChatContinuation: {actions: []}}}
          : {continuationContents: {liveChatContinuation: {
            continuations: [{invalidationContinuationData: {
              continuation: `C${Number(continuation.slice(1)) + 1}`,
              timeoutMs: 1000,
            }}],
          }}};
        return {ok: true, status: 200, json: async () => json, text: async () => ''};
      }
      return {ok: true, status: 200, text: async () => liveChatHTML, json: async () => ({})};
    });
    globalThis.fetch = fetchMock as any;
    const client = startChatClient(stream('youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'), settings, () => undefined, () => undefined);
    await advance(tenMinutes);
    client.stop();
    // 終わりのページの前に失敗回数を戻すと、毎回 3.5 秒の間隔のまま繰り返す(10 分で 400 回ほど)。
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(80);
  });

  it('YouTube: a quiet live chat keeps following the newest continuation without re-initialising', async () => {
    const liveChatHTML = '<script>ytcfg.set({"INNERTUBE_API_KEY":"key"});</script>"continuation":"C1"';
    const posted: string[] = [];
    let htmlFetches = 0;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('https://www.youtube.com/youtubei/v1/live_chat/get_live_chat')) {
        const continuation = JSON.parse(String(init?.body)).continuation as string;
        posted.push(continuation);
        const next = `C${Number(continuation.slice(1)) + 1}`;
        const json = {continuationContents: {liveChatContinuation: {
          continuations: [{invalidationContinuationData: {continuation: next, timeoutMs: 1000}}],
        }}};
        return {ok: true, status: 200, json: async () => json, text: async () => ''};
      }
      htmlFetches += 1;
      return {ok: true, status: 200, text: async () => liveChatHTML, json: async () => ({})};
    });
    globalThis.fetch = fetchMock as any;
    const client = startChatClient(stream('youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'), settings, () => undefined, () => undefined);
    await advance(30_000);
    client.stop();
    expect(htmlFetches).toBe(1);
    expect(posted.length).toBeGreaterThan(10);
    posted.forEach((value, index) => expect(value).toBe(`C${index + 1}`));
  });

  it('stop() cancels every pending reconnect', async () => {
    FakeSocket.autoClose = true;
    const client = startChatClient(stream('twitch', 'somechannel'), settings, () => undefined, () => undefined);
    await advance(10_000);
    client.stop();
    const count = FakeSocket.instances.length;
    await advance(tenMinutes);
    expect(FakeSocket.instances.length).toBe(count);
    expect(jest.getTimerCount()).toBe(0);
  });
});
