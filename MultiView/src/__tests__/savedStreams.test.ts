import {restoreSavedStreams, restoreSavedVolumes, uniqueStreams} from '../savedStreams';
import {makeStream} from '../playback';

describe('restoreSavedStreams', () => {
  it('keeps valid saved tabs in order', () => {
    expect(restoreSavedStreams([
      {id: 'twitch:xqc', platform: 'twitch', channel: 'xqc'},
      {id: 'youtube:@foo', platform: 'youtube', channel: '@foo'},
    ])).toEqual([
      {id: 'twitch:xqc', platform: 'twitch', channel: 'xqc'},
      {id: 'youtube:@foo', platform: 'youtube', channel: '@foo'},
    ]);
  });

  it('returns null for a value that is not a list', () => {
    expect(restoreSavedStreams({platform: 'kick', channel: 'a'})).toBeNull();
  });

  it('merges tabs that older versions saved separately but now share one id (kick "@name" and "name")', () => {
    // 以前の版は Kick/Twitch/ツイキャスでも先頭の @ を残して保存していた(id も 'kick:@name')。
    // 今は @ を取り除くので、2つが同じ id になり、同じ配信が2枠で二重に再生される。
    const restored = restoreSavedStreams([
      {id: 'kick:@name', platform: 'kick', channel: '@name'},
      {id: 'kick:name', platform: 'kick', channel: 'name'},
      {id: 'twitch:xqc', platform: 'twitch', channel: 'XQC'},
      {id: 'twitch:xqc', platform: 'twitch', channel: 'xqc'},
    ]);
    expect(restored).toEqual([
      {id: 'kick:name', platform: 'kick', channel: 'name'},
      {id: 'twitch:xqc', platform: 'twitch', channel: 'XQC'},
    ]);
    expect(new Set(restored!.map(stream => stream.id)).size).toBe(restored!.length);
  });

  it('drops entries with an unknown service or an empty channel', () => {
    expect(restoreSavedStreams([
      {platform: 'afreeca', channel: 'someone'},
      {platform: 'kick', channel: '   '},
      {platform: 'twitch', channel: '@'},
      {platform: 'kick', channel: null},
      {platform: 'twitcasting', channel: 'user1'},
    ])).toEqual([{id: 'twitcasting:user1', platform: 'twitcasting', channel: 'user1'}]);
  });
});

describe('uniqueStreams', () => {
  it('removes later duplicates of the same tab (for a hand-off list that names one stream twice)', () => {
    const list = [makeStream('kick', 'Foo'), makeStream('twitch', 'bar'), makeStream('kick', 'foo'), makeStream('kick', '@foo')];
    expect(uniqueStreams(list)).toEqual([makeStream('kick', 'Foo'), makeStream('twitch', 'bar')]);
  });
});

describe('restoreSavedVolumes', () => {
  it('keeps numeric volumes in range', () => {
    expect(restoreSavedVolumes({'kick:a': 0.5, 'twitch:b': 0, 'youtube:c': 1})).toEqual({'kick:a': 0.5, 'twitch:b': 0, 'youtube:c': 1});
  });

  it('drops or clamps broken values instead of passing them to the players', () => {
    expect(restoreSavedVolumes({
      'kick:a': '0.5',
      'kick:b': null,
      'kick:c': 3,
      'kick:d': -1,
      'kick:e': {},
    })).toEqual({'kick:c': 1, 'kick:d': 0});
  });

  it('returns null for a value that is not an object', () => {
    expect(restoreSavedVolumes([0.5])).toBeNull();
    expect(restoreSavedVolumes(null)).toBeNull();
  });
});
