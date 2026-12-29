// 注入スクリプト(文字列)を実際に評価して確かめるため、テストでは Function コンストラクタを使う。
/* eslint-disable no-new-func */
import {niconicoSessionScript} from '../niconico';

// 隠しセッション WebView のスクリプトを、にせの fetch / WebSocket の上で実際に動かして、
// NDGR のコメント区間(segment)の読み取りが途中で切れた時の扱いを確かめる。

function varint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 128) + 128);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
  return out;
}

function field(number: number, data: number[]): number[] {
  return [...varint(number * 8 + 2), ...varint(data.length), ...data];
}

// テストの文字列は ASCII だけなので、1 文字 = 1 バイト。
function ascii(text: string): number[] {
  return Array.from(text, char => char.charCodeAt(0));
}

class AsciiTextDecoder {
  decode(bytes: Uint8Array): string {
    return String.fromCharCode(...Array.from(bytes));
  }
}

function framed(message: number[]): number[] {
  return [...varint(message.length), ...message];
}

/** ChunkedMessage { meta { id }, message { chat { content } } } */
function chatMessage(id: string, text: string): number[] {
  return framed([...field(1, field(1, ascii(id))), ...field(2, field(1, field(1, ascii(text))))]);
}

/** ChunkedEntry { segment { uri } } */
function segmentEntry(uri: string): number[] {
  return framed(field(1, field(3, ascii(uri))));
}

type Step = {chunk: number[]} | {error: Error} | {done: true} | {hang: true};

function streamResponse(steps: Step[]) {
  let index = 0;
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          read(): Promise<{done: boolean; value?: Uint8Array}> {
            const step = steps[index];
            index += 1;
            if (!step || 'hang' in step) {
              return new Promise(() => undefined);
            }
            if ('error' in step) {
              return Promise.reject(step.error);
            }
            if ('done' in step) {
              return Promise.resolve({done: true});
            }
            return Promise.resolve({done: false, value: new Uint8Array(step.chunk)});
          },
          cancel: () => Promise.resolve(),
        };
      },
    },
  };
}

function dataProps(value: unknown): string {
  return JSON.stringify(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

const segmentURI = 'https://segment.example.test/s1';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: {data: string}) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  send = jest.fn();
  close = jest.fn();
  constructor(_url: string) {
    FakeWebSocket.instances.push(this);
  }
}

class FakeAbortController {
  signal = {};
  abort = jest.fn();
}

async function flushPromises() {
  for (let index = 0; index < 20; index += 1) {
    await Promise.resolve();
  }
}

/** 視聴ページ → WebSocket → VIEW(区間を 1 つ知らせる)まで進め、区間の応答は segmentResponse で返す。 */
async function startSession(segmentResponse: (fetchCount: number) => ReturnType<typeof streamResponse>) {
  FakeWebSocket.instances = [];
  const posts: any[] = [];
  const props = {site: {relive: {webSocketUrl: 'wss://example.test/ws'}, frontendId: 9}};
  const html = `<script id="embedded-data" data-props="${dataProps(props)}"></script>`;
  const counter = {segmentFetches: 0};
  const fetchMock = jest.fn((url: string) => {
    if (url.startsWith('/watch/')) {
      return Promise.resolve({ok: true, status: 200, text: async () => html});
    }
    if (url.startsWith('https://view.example.test/')) {
      // VIEW はこの区間を 1 回だけ知らせて、その後は黙ってつながったまま。
      return Promise.resolve(streamResponse([{chunk: segmentEntry(segmentURI)}, {hang: true}]));
    }
    if (url === segmentURI) {
      counter.segmentFetches += 1;
      return Promise.resolve(segmentResponse(counter.segmentFetches));
    }
    return Promise.reject(new Error(`unexpected fetch ${url}`));
  });
  new Function(
    'window', 'fetch', 'WebSocket', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
    'TextDecoder', 'AbortController',
    niconicoSessionScript('lv123', 'abr'),
  )(
    {ReactNativeWebView: {postMessage: (value: string) => posts.push(JSON.parse(value))}},
    fetchMock,
    FakeWebSocket,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AsciiTextDecoder,
    FakeAbortController,
  );
  await flushPromises();
  const socket = FakeWebSocket.instances[0];
  socket.onopen!();
  socket.onmessage!({data: JSON.stringify({type: 'messageServer', data: {viewUri: 'https://view.example.test/v'}})});
  await flushPromises();
  return {posts, counter};
}

function commentTexts(posts: any[]): string[] {
  return posts.filter(post => post.type === 'niconicoComment').map(post => post.text);
}

describe('niconico NDGR segment reader', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('re-reads a segment whose stream broke after some comments and passes each comment once', async () => {
    const {posts, counter} = await startSession(fetchCount =>
      fetchCount === 1
        // 1 件届いたところで通信が切れる。
        ? streamResponse([{chunk: chatMessage('comment-id-0001', 'first')}, {error: new Error('network connection lost')}])
        // 取り直すと、区間の頭からもう一度全部届く。
        : streamResponse([
          {chunk: [...chatMessage('comment-id-0001', 'first'), ...chatMessage('comment-id-0002', 'second')]},
          {done: true},
        ]),
    );
    expect(counter.segmentFetches).toBe(1);
    expect(commentTexts(posts)).toEqual(['first']);

    jest.advanceTimersByTime(1000);
    await flushPromises();

    expect(counter.segmentFetches).toBe(2);
    expect(commentTexts(posts)).toEqual(['first', 'second']);
    expect(posts.filter(post => post.type === 'niconicoCommentBridgeError')).toEqual([]);
  });

  it('does not re-read a segment that the server finished normally', async () => {
    const {posts, counter} = await startSession(() =>
      streamResponse([{chunk: chatMessage('comment-id-0001', 'only')}, {done: true}]),
    );
    jest.advanceTimersByTime(8000);
    await flushPromises();

    expect(counter.segmentFetches).toBe(1);
    expect(commentTexts(posts)).toEqual(['only']);
  });
});
