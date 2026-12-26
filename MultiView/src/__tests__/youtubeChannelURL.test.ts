import {parseStreamURL} from '../streamURL';
import {makeStream, resolveLiveYouTubeVideoID, webStreamURL} from '../playback';

describe('YouTube channel URLs', () => {
  const originalFetch = globalThis.fetch;
  let requested: string[];

  beforeEach(() => {
    requested = [];
    globalThis.fetch = jest.fn(async (url: string) => {
      requested.push(url);
      return {ok: false, url, text: async () => ''} as unknown as Response;
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('keeps only the handle when a handle URL has a tab path or extra params', () => {
    expect(parseStreamURL('https://www.youtube.com/@LofiGirl/live')).toEqual({platform: 'youtube', channel: '@LofiGirl'});
    expect(parseStreamURL('https://m.youtube.com/@LofiGirl/streams?si=abc')).toEqual({platform: 'youtube', channel: '@LofiGirl'});
    expect(parseStreamURL('https://www.youtube.com/channel/UCSJ4gkVC6NrvII8umztf0Ow/featured')).toEqual({
      platform: 'youtube',
      channel: 'channel/UCSJ4gkVC6NrvII8umztf0Ow',
    });
  });

  it('opens the live page of a handle stream without doubling /live', () => {
    expect(webStreamURL(makeStream('youtube', '@LofiGirl/live'))).toBe('https://m.youtube.com/@LofiGirl/live');
  });

  it('resolves channel-ID streams on the channel live page, not as an encoded handle', async () => {
    await resolveLiveYouTubeVideoID('channel/UCSJ4gkVC6NrvII8umztf0Ow');
    expect(requested[0]).toBe('https://www.youtube.com/channel/UCSJ4gkVC6NrvII8umztf0Ow/live');
  });

  it('resolves streams saved with a handle tab path on the handle live page', async () => {
    await resolveLiveYouTubeVideoID('@LofiGirl/live');
    expect(requested[0]).toBe('https://www.youtube.com/@LofiGirl/live');
  });
});

describe('liveResolutionURL (コメント送信でも使う)', () => {
  it('channel/UC… を @ のハンドルにしない', () => {
    const {liveResolutionURL} = require('../playback');
    expect(liveResolutionURL('channel/UCabcdefghijklmnopqrstuv')).toBe(
      'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv/live',
    );
    expect(liveResolutionURL('@LofiGirl/live')).toBe('https://www.youtube.com/@LofiGirl/live');
  });
});
