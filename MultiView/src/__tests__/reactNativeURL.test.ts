// アプリの中の URL は Node の URL ではなく、React Native が入れる簡易版
// (react-native/Libraries/Blob/URL。setUpXHR が global.URL を置き換える)。
// 簡易版は http(s) 以外の hostname を常に '' にし、パスやクエリに @ があると
// その後ろを hostname として返す。Jest の既定(Node の URL)では隠れるので、ここでは
// global.URL / URLSearchParams をアプリと同じ簡易版に差し替えて確かめる。
import {completeOAuthRedirect, defaultAuthState, isOAuthRedirectForPending} from '../auth';
import {liveResolutionURL, youtubeVideoId} from '../playback';
import {parseURLParts} from '../urlParts';

// 型定義の無いモジュールなので require で読む。
// eslint-disable-next-line @react-native/no-deep-imports -- アプリと同じ簡易版の URL そのものを試すため
const {URL: ReactNativeURL, URLSearchParams: ReactNativeURLSearchParams} = require('react-native/Libraries/Blob/URL');

const originalURL = globalThis.URL;
const originalURLSearchParams = globalThis.URLSearchParams;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  (globalThis as any).URL = ReactNativeURL;
  (globalThis as any).URLSearchParams = ReactNativeURLSearchParams;
});

afterEach(() => {
  globalThis.URL = originalURL;
  globalThis.URLSearchParams = originalURLSearchParams;
  globalThis.fetch = originalFetch;
});

describe('React Native の URL のもとでの読み取り', () => {
  it('Kick のログインの戻り(multiview://kick-oauth)を受け付ける', () => {
    const pending = {
      service: 'kick' as const,
      state: 'state',
      verifier: 'pkce',
      redirectURI: 'https://tonton888115.github.io/MultiView/kick-oauth.html',
    };
    expect(isOAuthRedirectForPending(pending, 'multiview://kick-oauth?code=one&state=state')).toBe(true);
    // 別のサービスへの戻りは受け付けない。
    expect(isOAuthRedirectForPending(pending, 'multiview://twitcasting-oauth?code=stale')).toBe(false);
  });

  it('戻り先が multiview:// のとき、別のサービスへの戻りを受け付けない', () => {
    const pending = {service: 'twitcasting' as const, state: 'state', redirectURI: 'multiview://twitcasting-oauth'};
    expect(isOAuthRedirectForPending(pending, 'multiview://twitcasting-oauth#access_token=one&state=state')).toBe(true);
    expect(isOAuthRedirectForPending(pending, 'multiview://kick-oauth?code=one&state=state')).toBe(false);
  });

  it('ログインの戻りの値に / や = があっても切らずに読む', async () => {
    const next = await completeOAuthRedirect(defaultAuthState, {
      service: 'twitcasting',
      state: 'st=ate',
      redirectURI: 'multiview://twitcasting-oauth',
    }, 'multiview://twitcasting-oauth#access_token=ab/cd%3D%3D&state=st%3Date');
    expect(next.twitcasting.token?.accessToken).toBe('ab/cd==');
  });

  it('YouTube の @handle の URL からライブの解決先を作る', () => {
    expect(liveResolutionURL('https://www.youtube.com/@Foo/live')).toBe('https://www.youtube.com/@Foo/live');
    expect(liveResolutionURL('https://www.youtube.com/@Foo')).toBe('https://www.youtube.com/@Foo/live');
    // YouTube 以外の URL は従来どおり取りに行かない。
    expect(liveResolutionURL('https://example.com/@Foo')).toBeNull();
    // 「\」の前がホスト(Node・ブラウザ・Android の通信と同じ読み方)。YouTube 以外へは取りに行かない
    expect(liveResolutionURL('https://evil.example\\@www.youtube.com/live')).toBeNull();
    expect(liveResolutionURL('@Foo')).toBe('https://www.youtube.com/@Foo/live');
    expect(liveResolutionURL('channel/UC1234567890')).toBe('https://www.youtube.com/channel/UC1234567890/live');
  });

  it('URL のどこかに @ があっても YouTube の動画 ID を読む', () => {
    expect(youtubeVideoId('https://www.youtube.com/watch?v=abcdefghijk&ref=a@b')).toBe('abcdefghijk');
    expect(youtubeVideoId('https://YouTube.com/watch?v=abcdefghijk')).toBe('abcdefghijk');
    expect(youtubeVideoId('https://www.youtube.com/@Foo/live')).toBeNull();
  });
});

describe('parseURLParts', () => {
  it('Node の URL と同じ hostname・パス・クエリを返す', () => {
    const samples = [
      'https://www.youtube.com/@Foo/live?si=x#t',
      'https://user:pass@Example.COM:8080/a/b?x=1&y=2',
      'multiview://kick-oauth?code=one&state=state',
      'multiview://twitch-oauth#access_token=abc&state=xyz',
      'https://youtu.be/abcdefghijk',
      // http(s) では「\」を「/」とみなし、スキームの後ろの斜線の数は問わない
      'https://evil.example\\@www.youtube.com/live',
      'https:/www.youtube.com/@Foo',
      'https:www.youtube.com/@Foo/live',
      'HTTPS://H.example\\a\\b?q=\\x#\\y',
    ];
    samples.forEach(sample => {
      const parts = parseURLParts(sample);
      const expected = new originalURL(sample);
      expect(parts?.protocol).toBe(expected.protocol);
      expect(parts?.hostname).toBe(expected.hostname);
      expect(parts?.search).toBe(expected.search);
      expect(parts?.hash).toBe(expected.hash);
      expect((parts?.pathname || '/').replace(/^$/, '/')).toBe(expected.pathname || '/');
    });
  });

  it('スキームのない値は null', () => {
    expect(parseURLParts('@Foo')).toBeNull();
    expect(parseURLParts('channel/UC123')).toBeNull();
    expect(parseURLParts('')).toBeNull();
  });

  it('クエリの値は最初の = で分け、+ を空白に、%XX を戻す', () => {
    const parts = parseURLParts('https://a.example/?d=YWJj%3D%3D&e=a+b&f=x=y&g=%E3%81%82&h=%E0%A4%A&d=second');
    expect(parts?.query.get('d')).toBe('YWJj==');
    expect(parts?.query.get('e')).toBe('a b');
    expect(parts?.query.get('f')).toBe('x=y');
    expect(parts?.query.get('g')).toBe('あ');
    // 壊れた %XX はそのまま残す(例外にしない)。
    expect(parts?.query.get('h')).toBe('%E0%A4%A');
  });
});
