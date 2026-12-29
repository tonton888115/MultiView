import {compactHandoffCode, decodeHandoff, encodeBase64Utf8, handoffURL} from '../handoff';
import {makeStream} from '../playback';
import {StreamItem} from '../types';

const streams: StreamItem[] = [
  {id: 'twitch:fps_shaka', platform: 'twitch', channel: 'fps_shaka'},
  {id: 'niconico:lv123', platform: 'niconico', channel: 'lv123'},
];

describe('handoff QR compatibility contract', () => {
  it('round-trips the compact code (raw base64, iOS QR format)', () => {
    const code = compactHandoffCode(streams, 'grid');
    const decoded = decodeHandoff(code);
    expect(decoded.streams).toEqual([
      {platform: 'twitch', channel: 'fps_shaka'},
      {platform: 'niconico', channel: 'lv123'},
    ]);
    expect(decoded.settings).toEqual({layoutMode: 'grid'});
  });

  it('round-trips the URL form (Android QR format, also accepted by iOS decode)', () => {
    const url = handoffURL(streams, 'stacked');
    expect(url.startsWith('multiview://handoff?d=')).toBe(true);
    const decoded = decodeHandoff(url);
    expect(decoded.streams).toHaveLength(2);
    expect(decoded.settings).toEqual({layoutMode: 'stacked'});
  });

  it('accepts an iOS HandoffPayload JSON encoded as base64 (v:1, s:[{p,c}], layout)', () => {
    // iOS Handoff.swift encodedCode() = base64(JSON {v,s,layout})
    const iosCode = encodeBase64Utf8(JSON.stringify({v: 1, s: [{p: 'youtube', c: '@LofiGirl'}], layout: 'grid'}));
    const decoded = decodeHandoff(iosCode);
    expect(decoded.streams).toEqual([{platform: 'youtube', channel: '@LofiGirl'}]);
  });

  it('handles multibyte channels (UTF-8) through the QR URL form', () => {
    const multibyte: StreamItem[] = [{id: 'twitcasting:配信者', platform: 'twitcasting', channel: '配信者'}];
    const decoded = decodeHandoff(handoffURL(multibyte, 'grid'));
    expect(decoded.streams).toEqual([{platform: 'twitcasting', channel: '配信者'}]);
  });

  it('rejects garbage input', () => {
    expect(() => decodeHandoff('not-a-code')).toThrow();
    expect(() => decodeHandoff('')).toThrow();
  });
});

describe('handoff input validation (deep links can come from any app or page)', () => {
  it('drops unknown platforms and empty channels', () => {
    const code = encodeBase64Utf8(JSON.stringify({
      v: 1,
      s: [{p: 'twitch', c: 'ok'}, {p: 'evil', c: 'x'}, {p: 'kick', c: '   '}, {p: 'kick', c: 42}, null],
    }));
    expect(decodeHandoff(code).streams).toEqual([{platform: 'twitch', channel: 'ok'}]);
  });

  it('applies the same filter to the legacy {streams, settings} JSON form', () => {
    const decoded = decodeHandoff(JSON.stringify({
      streams: [{platform: 'youtube', channel: ' @a '}, {platform: 'nope', channel: 'b'}],
      settings: {layoutMode: 'grid'},
    }));
    expect(decoded.streams).toEqual([{platform: 'youtube', channel: '@a'}]);
  });
});

describe('handoff entries that would become the same Android tab', () => {
  // Android の視聴タブは platform:チャンネル(小文字、Twitch/Kick/ツイキャスは先頭@なし)を id にする。
  // iOS はタブごとに UUID を振るため、大文字小文字や先頭@だけ違う同じチャンネルを別のタブとして持てる。
  it('keeps only the first entry for channels that map to the same tab id', () => {
    const code = encodeBase64Utf8(JSON.stringify({
      v: 1,
      s: [
        {p: 'twitch', c: 'Foo'},
        {p: 'twitch', c: 'foo'},
        {p: 'twitch', c: '@foo'},
        {p: 'kick', c: 'foo'},
        {p: 'youtube', c: '@Lofi'},
        {p: 'youtube', c: '@@lofi'},
      ],
    }));
    const decoded = decodeHandoff(code);
    expect(decoded.streams).toEqual([
      {platform: 'twitch', channel: 'Foo'},
      {platform: 'kick', channel: 'foo'},
      {platform: 'youtube', channel: '@Lofi'},
    ]);
    const ids = decoded.streams.map(stream => makeStream(stream.platform, stream.channel).id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('drops entries whose channel is only "@" on services that strip it', () => {
    const decoded = decodeHandoff(JSON.stringify({
      streams: [{platform: 'twitch', channel: '@'}, {platform: 'kick', channel: ' @@ '}, {platform: 'twitch', channel: 'ok'}],
    }));
    expect(decoded.streams).toEqual([{platform: 'twitch', channel: 'ok'}]);
    decoded.streams.forEach(stream => expect(makeStream(stream.platform, stream.channel).channel).not.toBe(''));
  });
});
