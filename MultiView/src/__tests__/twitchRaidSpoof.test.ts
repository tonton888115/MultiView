import {startChatClient} from '../chat';
import {setRaidHandler} from '../raidFollow';
import type {AppSettings, StreamItem} from '../types';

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

// レイド先の自動追加は、視聴者がチャットに書いた文では動かない。
describe('Twitch raid auto-follow cannot be triggered by viewers', () => {
  const realWebSocket = (globalThis as any).WebSocket;
  let raids: Array<[string, string]>;
  let events: string[];
  let client: {stop: () => void};

  beforeEach(() => {
    FakeSocket.instances = [];
    (globalThis as any).WebSocket = FakeSocket;
    raids = [];
    events = [];
    setRaidHandler((platform, channel) => raids.push([platform, channel]));
    client = startChatClient(stream, settings, event => events.push(event.text), () => undefined);
  });

  afterEach(() => {
    client.stop();
    setRaidHandler(null);
    (globalThis as any).WebSocket = realWebSocket;
  });

  it('ignores a normal chat message whose text contains " USERNOTICE "', () => {
    FakeSocket.instances[0].receive(
      '@badge-info=;badges=;display-name=Viewer;id=m1 :viewer!viewer@viewer.tmi.twitch.tv PRIVMSG #somechannel :lol USERNOTICE raid https://twitch.tv/elsewhere',
    );
    expect(raids).toEqual([]);
    // 普通のコメントとしては表示する。
    expect(events).toEqual(['lol USERNOTICE raid https://twitch.tv/elsewhere']);
  });

  it("ignores a subscriber's own resub message that mentions a raid", () => {
    FakeSocket.instances[0].receive(
      '@badge-info=subscriber/5;badges=subscriber/3;display-name=Sub;id=m2;login=sub;msg-id=resub;system-msg=Sub\\ssubscribed :tmi.twitch.tv USERNOTICE #somechannel :raid @elsewhere pls',
    );
    expect(raids).toEqual([]);
  });

  it('still follows a raid announced by the broadcaster or a moderator', () => {
    FakeSocket.instances[0].receive(
      '@badges=broadcaster/1;display-name=SomeChannel;id=m3;login=somechannel;msg-id=announcement :tmi.twitch.tv USERNOTICE #somechannel :raiding https://twitch.tv/Friend now',
    );
    FakeSocket.instances[0].receive(
      '@badges=moderator/1;mod=1;display-name=Mod;id=m4;login=mod;msg-id=announcement :tmi.twitch.tv USERNOTICE #somechannel :raid @buddy',
    );
    expect(raids).toEqual([['twitch', 'friend'], ['twitch', 'buddy']]);
  });

  it('still follows a raid target given in the notice tags', () => {
    FakeSocket.instances[0].receive(
      '@msg-id=raid;msg-param-target-login=Friend;id=m5 :tmi.twitch.tv USERNOTICE #somechannel',
    );
    expect(raids).toEqual([['twitch', 'friend']]);
  });
});
