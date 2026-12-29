import {startChatClient} from '../chat';
import {setRaidHandler} from '../raidFollow';
import type {AppSettings, StreamItem} from '../types';

// Kick の外へのレイド(ホスト)は、チャット欄を移る ChatMoveToSupportedChannelEvent で届く。
// iOS(KickPlayer.handleKickEvent)はこのイベントでレイド先へ自動で移るが、Android は
// イベント名に host / raid を含むものしかレイドとして見ていなかった。

type Handler = ((event?: any) => void) | null;

class FakeSocket {
  static instances: FakeSocket[] = [];
  onopen: Handler = null;
  onmessage: Handler = null;
  onerror: Handler = null;
  onclose: Handler = null;
  sent: string[] = [];
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.onclose?.({});
  }
}

function jsonResponse(json: unknown) {
  return {ok: true, status: 200, json: async () => json};
}

const settings = {showDanmaku: true} as AppSettings;
const stream: StreamItem = {id: 'kick:own', platform: 'kick', channel: 'own'};

describe('Kick のチャット欄の移動(ChatMoveToSupportedChannelEvent)', () => {
  const realFetch = globalThis.fetch;
  const realWebSocket = (globalThis as any).WebSocket;

  beforeEach(() => {
    FakeSocket.instances = [];
    (globalThis as any).WebSocket = FakeSocket;
    globalThis.fetch = jest.fn(async (url: string) => {
      if (url.startsWith('https://kick.com/api/v2/channels/')) {
        return jsonResponse({id: 10, chatroom: {id: 20}});
      }
      if (url.includes('/chat/connection')) {
        return jsonResponse({
          data: {
            mode: 'websocket',
            connections: [{provider: 'pusher', credentials: {app_key: 'key', cluster: 'us2'}}],
          },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as any;
  });

  afterEach(() => {
    setRaidHandler(null);
    globalThis.fetch = realFetch;
    (globalThis as any).WebSocket = realWebSocket;
  });

  async function openSocket(): Promise<FakeSocket> {
    for (let i = 0; i < 20 && FakeSocket.instances.length === 0; i += 1) {
      await Promise.resolve();
    }
    const socket = FakeSocket.instances[0];
    expect(socket).toBeDefined();
    socket.onopen?.({});
    return socket;
  }

  function deliver(socket: FakeSocket, event: string, data: unknown) {
    socket.onmessage?.({data: JSON.stringify({event, channel: 'chatrooms.20.v2', data: JSON.stringify(data)})});
  }

  it('移動先のチャンネルをレイド先として知らせる', async () => {
    const raids: Array<[string, string]> = [];
    setRaidHandler((platform, channel) => raids.push([platform, channel]));
    const client = startChatClient(stream, settings, () => undefined, () => undefined);
    const socket = await openSocket();

    deliver(socket, 'App\\Events\\ChatMoveToSupportedChannelEvent', {
      channel: {id: 10, slug: 'own'},
      slug: 'own',
      hosted: {id: 30, username: 'Target', slug: 'target', viewers_count: 120, is_live: true},
    });

    expect(raids).toEqual([['kick', 'target']]);
    client.stop();
  });

  it('移動先が自分のチャンネルなら知らせない', async () => {
    const raids: Array<[string, string]> = [];
    setRaidHandler((platform, channel) => raids.push([platform, channel]));
    const client = startChatClient(stream, settings, () => undefined, () => undefined);
    const socket = await openSocket();

    deliver(socket, 'App\\Events\\ChatMoveToSupportedChannelEvent', {channel: {id: 10, slug: 'own'}});

    expect(raids).toEqual([]);
    client.stop();
  });
});
