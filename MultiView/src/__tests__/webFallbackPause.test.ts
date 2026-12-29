// 注入スクリプト(文字列)を実際に評価して確かめるため、Function コンストラクタを使う。
/* eslint-disable no-new-func */
import {webFallbackScript} from '../webInject';
import {webMediaCommand} from '../useWebMediaControl';

// ツイキャスの公式ページでの再生は、2 秒おきにプレイヤーを画面いっぱいに整え、video を再生し直す。
// アプリが一時停止を送っている間(同じ配信を拡大表示している間のセルなど)は、再生し直さない。
describe('webFallbackScript の一時停止(ツイキャス)', () => {
  type Media = {
    muted: boolean;
    volume: number;
    paused: boolean;
    setAttribute: () => void;
    style: {setProperty: () => void};
    play: jest.Mock;
    pause: jest.Mock;
  };
  const makeMedia = (): Media => {
    const media: Media = {
      muted: false,
      volume: 1,
      paused: false,
      setAttribute: () => undefined,
      style: {setProperty: () => undefined},
      play: jest.fn(() => {
        media.paused = false;
      }),
      pause: jest.fn(() => {
        media.paused = true;
      }),
    };
    return media;
  };

  const load = (media: Media[]) => {
    const fakeWindow: Record<string, unknown> = {};
    const fakeDocument = {
      documentElement: {style: {setProperty: () => undefined}},
      body: null,
      querySelector: (selector: string) => (selector === 'video' ? media[0] ?? null : null),
      querySelectorAll: (selector: string) => (/video|audio/.test(selector) ? media.slice() : []),
    };
    class FakeMutationObserver {
      observe() {}
    }
    new Function('window', 'document', 'MutationObserver', webFallbackScript(false, 'twitcasting'))(
      fakeWindow,
      fakeDocument,
      FakeMutationObserver,
    );
    // アプリからの命令(useWebMediaControl が送るものと同じ)。
    return (volume: number, paused: boolean) =>
      new Function('window', 'document', webMediaCommand(volume, false, paused))(fakeWindow, fakeDocument);
  };

  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('一時停止の間は、2 秒おきの整えで video を再生し直さない', () => {
    const media = [makeMedia()];
    const send = load(media);
    send(0.5, true);
    expect(media[0].paused).toBe(true);
    media[0].play.mockClear();

    jest.advanceTimersByTime(6500);
    expect(media[0].play).not.toHaveBeenCalled();
    expect(media[0].paused).toBe(true);
  });

  it('再生に戻した後は、これまでどおり 2 秒おきに再生し直す', () => {
    const media = [makeMedia()];
    const send = load(media);
    send(0.5, true);
    send(0.5, false);
    media[0].pause();
    media[0].play.mockClear();

    jest.advanceTimersByTime(2100);
    expect(media[0].play).toHaveBeenCalled();
    expect(media[0].paused).toBe(false);
  });
});
