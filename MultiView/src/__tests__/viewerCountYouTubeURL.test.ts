import {fetchViewerCount} from '../viewerCount';
import {makeStream} from '../playback';

// ライブ動画IDの解決に失敗したとき、視聴者数はチャンネルのライブページから読む。
// そのページの URL が「@channel%2FUC…」のような存在しない形にならないことを確かめる。
describe('YouTube viewer count fallback URL', () => {
  const originalFetch = globalThis.fetch;
  let requested: string[];

  beforeEach(() => {
    requested = [];
    globalThis.fetch = jest.fn(async (url: string) => {
      requested.push(url);
      // 動画IDは見つからず(ok: false)、フォールバックのページには視聴者数がある。
      return {
        ok: false,
        url,
        text: async () => '"concurrentViewers":"1234"',
        json: async () => ({}),
      } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('reads channel/UC… streams from the channel live page, not an encoded handle', async () => {
    const count = await fetchViewerCount(makeStream('youtube', 'channel/UCSJ4gkVC6NrvII8umztf0Ow'));
    const last = requested[requested.length - 1];
    expect(last).toBe('https://www.youtube.com/channel/UCSJ4gkVC6NrvII8umztf0Ow/live');
    expect(requested.some(url => url.includes('%2F'))).toBe(false);
    expect(count).toBe(1234);
  });

  it('reads handle streams saved with a tab path from the handle live page', async () => {
    await fetchViewerCount(makeStream('youtube', '@LofiGirl/live'));
    const last = requested[requested.length - 1];
    expect(last).toBe('https://www.youtube.com/@LofiGirl/live');
  });

  it('keeps plain handles working', async () => {
    await fetchViewerCount(makeStream('youtube', 'LofiGirl'));
    expect(requested[requested.length - 1]).toBe('https://www.youtube.com/@LofiGirl/live');
    await fetchViewerCount(makeStream('youtube', '@LofiGirl'));
    expect(requested[requested.length - 1]).toBe('https://www.youtube.com/@LofiGirl/live');
  });
});
