import {parseStreamURL} from '../streamURL';
import {liveResolutionURL, youtubeVideoId} from '../playback';

describe('Twitch popout / moderator / embed URLs', () => {
  it('takes the channel after the popout, moderator or embed path', () => {
    expect(parseStreamURL('https://www.twitch.tv/popout/xqc/chat?popout=')).toEqual({platform: 'twitch', channel: 'xqc'});
    expect(parseStreamURL('https://www.twitch.tv/moderator/shroud')).toEqual({platform: 'twitch', channel: 'shroud'});
    expect(parseStreamURL('https://www.twitch.tv/embed/lirik/chat?parent=example.com')).toEqual({platform: 'twitch', channel: 'lirik'});
  });

  it('does not add a stream named "popout" or "moderator" when no channel follows', () => {
    expect(parseStreamURL('https://www.twitch.tv/popout')).toBeNull();
    expect(parseStreamURL('https://www.twitch.tv/moderator/')).toBeNull();
  });

  it('keeps ordinary channel URLs', () => {
    expect(parseStreamURL('https://www.twitch.tv/xqc')).toEqual({platform: 'twitch', channel: 'xqc'});
    expect(parseStreamURL('https://m.twitch.tv/xqc/home')).toEqual({platform: 'twitch', channel: 'xqc'});
  });
});

describe('YouTube host checks', () => {
  it('rejects hosts that only contain "youtube.com"', () => {
    expect(parseStreamURL('https://notyoutube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(parseStreamURL('https://youtube.com.example.net/@LofiGirl')).toBeNull();
    expect(youtubeVideoId('https://notyoutube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(youtubeVideoId('https://youtube.com.example.net/live/dQw4w9WgXcQ')).toBeNull();
  });

  it('does not send a non-YouTube URL to the live resolution request as-is', () => {
    expect(liveResolutionURL('https://notyoutube.com/c/LofiGirl')).toBeNull();
  });

  it('keeps youtube.com and its subdomains', () => {
    expect(parseStreamURL('https://m.youtube.com/watch?v=dQw4w9WgXcQ')).toEqual({platform: 'youtube', channel: 'dQw4w9WgXcQ'});
    expect(parseStreamURL('https://youtube.com/@LofiGirl')).toEqual({platform: 'youtube', channel: '@LofiGirl'});
    expect(parseStreamURL('https://music.youtube.com/watch?v=dQw4w9WgXcQ')).toEqual({platform: 'youtube', channel: 'dQw4w9WgXcQ'});
    expect(youtubeVideoId('https://m.youtube.com/live/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(youtubeVideoId('dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(liveResolutionURL('https://m.youtube.com/@LofiGirl/streams')).toBe('https://www.youtube.com/@LofiGirl/live');
  });

  it('rejects niconico look-alike hosts but keeps the mobile host', () => {
    expect(parseStreamURL('https://notlive.nicovideo.jp.example.net/watch/lv123')).toBeNull();
    expect(parseStreamURL('https://sp.live.nicovideo.jp/watch/lv123')).toEqual({platform: 'niconico', channel: 'lv123'});
  });
});

describe('URLs pasted without https://', () => {
  it('reads the platform and channel from a pasted host/path', () => {
    expect(parseStreamURL('twitch.tv/xqc')).toEqual({platform: 'twitch', channel: 'xqc'});
    expect(parseStreamURL('www.twitch.tv/popout/xqc/chat')).toEqual({platform: 'twitch', channel: 'xqc'});
    expect(parseStreamURL('kick.com/xqc')).toEqual({platform: 'kick', channel: 'xqc'});
    expect(parseStreamURL('youtube.com/@LofiGirl/live')).toEqual({platform: 'youtube', channel: '@LofiGirl'});
    expect(parseStreamURL('m.youtube.com/watch?v=dQw4w9WgXcQ')).toEqual({platform: 'youtube', channel: 'dQw4w9WgXcQ'});
    expect(parseStreamURL('youtu.be/dQw4w9WgXcQ')).toEqual({platform: 'youtube', channel: 'dQw4w9WgXcQ'});
    expect(parseStreamURL('twitcasting.tv/caster')).toEqual({platform: 'twitcasting', channel: 'caster'});
    expect(parseStreamURL(' live.nicovideo.jp/watch/lv123 ')).toEqual({platform: 'niconico', channel: 'lv123'});
  });

  it('still treats plain channel names and handles as non-URLs', () => {
    expect(parseStreamURL('xqc')).toBeNull();
    expect(parseStreamURL('@LofiGirl')).toBeNull();
    expect(parseStreamURL('channel/UCSJ4gkVC6NrvII8umztf0Ow')).toBeNull();
  });
});

describe('site pages that are not channels (following/ranking tabs post every tapped link)', () => {
  it('does not treat the Twitch search page as a channel named "search"', () => {
    expect(parseStreamURL('https://m.twitch.tv/search?term=xqc')).toBeNull();
    expect(parseStreamURL('https://www.twitch.tv/search?term=xqc')).toBeNull();
    expect(parseStreamURL('https://www.twitch.tv/xqc')).toEqual({platform: 'twitch', channel: 'xqc'});
  });

  it('does not treat TwitCasting .php pages as a user ID', () => {
    expect(parseStreamURL('https://twitcasting.tv/indexcaslist.php')).toBeNull();
    expect(parseStreamURL('https://twitcasting.tv/streamserver.php?target=caster')).toBeNull();
    expect(parseStreamURL('https://twitcasting.tv/c:caster')).toEqual({platform: 'twitcasting', channel: 'c:caster'});
    expect(parseStreamURL('https://twitcasting.tv/caster/movie/123')).toEqual({platform: 'twitcasting', channel: 'caster'});
  });
});
