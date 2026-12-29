import {startChatClient} from '../chat';
import type {AppSettings, ChatEvent, StreamItem} from '../types';

type Handler = ((event?: any) => void) | null;

class FakeSocket {
  static instances: FakeSocket[] = [];
  onopen: Handler = null;
  onmessage: Handler = null;
  onerror: Handler = null;
  onclose: Handler = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send() {}
  close() {}
  receive(data: string) {
    this.onmessage?.({data});
  }
}

const settings = {showDanmaku: true} as AppSettings;
const stream: StreamItem = {id: 'twitch:somechannel', platform: 'twitch', channel: 'somechannel'};

// /me のコメントは「\u0001ACTION 本文\u0001」で届く。囲みを外した本文を流す。
describe('Twitch /me (CTCP ACTION) messages', () => {
  const realWebSocket = (globalThis as any).WebSocket;
  let events: ChatEvent[];
  let client: {stop: () => void};

  beforeEach(() => {
    FakeSocket.instances = [];
    (globalThis as any).WebSocket = FakeSocket;
    events = [];
    client = startChatClient(stream, settings, event => events.push(event), () => undefined);
  });

  afterEach(() => {
    client.stop();
    (globalThis as any).WebSocket = realWebSocket;
  });

  it('shows only the action text, without the CTCP wrapper', () => {
    FakeSocket.instances[0].receive(
      '@display-name=Viewer;id=a1;emotes= :viewer!viewer@viewer.tmi.twitch.tv PRIVMSG #somechannel :\u0001ACTION waves hello\u0001\r\n',
    );
    expect(events).toHaveLength(1);
    expect(events[0].text).toBe('waves hello');
    expect(events[0].tokens).toEqual([{kind: 'text', text: 'waves hello'}]);
  });

  it('places emotes by their positions in the action text', () => {
    // "Kappa" は本文 "hi Kappa" の 3〜7 文字目。
    FakeSocket.instances[0].receive(
      '@display-name=Viewer;id=a2;emotes=25:3-7 :viewer!viewer@viewer.tmi.twitch.tv PRIVMSG #somechannel :\u0001ACTION hi Kappa\u0001\r\n',
    );
    expect(events).toHaveLength(1);
    expect(events[0].tokens).toEqual([
      {kind: 'text', text: 'hi '},
      {kind: 'image', url: 'https://static-cdn.jtvnw.net/emoticons/v2/25/animated/dark/2.0', alt: 'Kappa'},
    ]);
  });

  it('leaves ordinary messages unchanged', () => {
    FakeSocket.instances[0].receive(
      '@display-name=Viewer;id=a3 :viewer!viewer@viewer.tmi.twitch.tv PRIVMSG #somechannel :ACTION is just a word here\r\n',
    );
    expect(events[0].text).toBe('ACTION is just a word here');
  });
});
