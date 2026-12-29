// 注入スクリプト(文字列)を実際に評価して確かめるため、Function コンストラクタを使う。
/* eslint-disable no-new-func */
import {youtubeIframeHTML} from '../playback';
import {webMediaCommand} from '../useWebMediaControl';

// YouTube iframe のページ(youtubeIframeHTML)へ、アプリが一時停止を送っている間
// (同じ配信を拡大表示している間のセルなど)は、プレイヤーの準備ができても再生を始めない。

type FakePlayer = {
  playVideo: jest.Mock;
  pauseVideo: jest.Mock;
  mute: jest.Mock;
  unMute: jest.Mock;
  setVolume: jest.Mock;
};

const PlayerState = {UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5};

function loadPage() {
  const html = youtubeIframeHTML('abcdefghijk');
  const inline = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g)).map(match => match[1]).join('\n');
  const fakeWindow: Record<string, any> = {};
  const fakeDocument = {
    getElementById: () => ({style: {}, textContent: ''}),
    querySelectorAll: () => [],
  };
  let events: Record<string, (event?: any) => void> = {};
  const player: FakePlayer = {
    playVideo: jest.fn(),
    pauseVideo: jest.fn(),
    mute: jest.fn(),
    unMute: jest.fn(),
    setVolume: jest.fn(),
  };
  const YT = {
    PlayerState,
    Player: function (_id: string, options: {events: Record<string, (event?: any) => void>}) {
      events = options.events;
      return player;
    },
  };
  new Function('window', 'document', 'YT', inline)(fakeWindow, fakeDocument, YT);
  const send = (volume: number, paused: boolean) =>
    new Function('window', 'document', webMediaCommand(volume, false, paused))(fakeWindow, fakeDocument);
  const apiReady = () => fakeWindow.onYouTubeIframeAPIReady();
  return {player, send, apiReady, events: () => events};
}

describe('YouTube iframe の一時停止', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('読み込みの直後に一時停止が届いていれば、準備ができても再生を始めない', () => {
    const page = loadPage();
    // onLoadEnd で送り直す命令は、プレイヤーを作る前に届く。
    page.send(0.6, true);
    page.apiReady();
    page.events().onReady();
    expect(page.player.playVideo).not.toHaveBeenCalled();

    // 自動再生の止まり(UNSTARTED・PAUSED)からも、勝手に再生し直さない。
    page.events().onStateChange({data: PlayerState.UNSTARTED, target: page.player});
    jest.advanceTimersByTime(1000);
    expect(page.player.playVideo).not.toHaveBeenCalled();
  });

  it('一時停止の後に YouTube 側の自動再生で再生が始まっても、すぐ止める', () => {
    const page = loadPage();
    page.send(0.6, true);
    page.apiReady();
    page.events().onReady();
    page.player.pauseVideo.mockClear();
    // playerVars の autoplay で、一時停止より後に再生が始まった場合
    page.events().onStateChange({data: PlayerState.PLAYING, target: page.player});
    expect(page.player.pauseVideo).toHaveBeenCalled();
  });

  it('自動再生のやり直しを待つ間に一時停止が届いたら、やり直さない', () => {
    const page = loadPage();
    page.send(0.6, false);
    page.apiReady();
    page.events().onReady();
    page.events().onStateChange({data: PlayerState.UNSTARTED, target: page.player});
    page.send(0.6, true);
    page.player.playVideo.mockClear();
    jest.advanceTimersByTime(1000);
    expect(page.player.playVideo).not.toHaveBeenCalled();
  });

  it('一時停止の間に音量が変わっても、再生を始めない', () => {
    const page = loadPage();
    page.apiReady();
    page.events().onReady();
    page.send(0.6, true);
    page.player.playVideo.mockClear();

    page.send(0.3, true);
    expect(page.player.playVideo).not.toHaveBeenCalled();
    expect(page.player.setVolume).toHaveBeenLastCalledWith(30);
  });

  it('再生に戻すと再生を始める', () => {
    const page = loadPage();
    page.send(0.6, true);
    page.apiReady();
    page.events().onReady();
    page.send(0.6, false);
    expect(page.player.playVideo).toHaveBeenCalled();
    expect(page.player.unMute).toHaveBeenCalled();
    expect(page.player.setVolume).toHaveBeenLastCalledWith(60);
  });

  it('一時停止を送っていなければ、これまでどおり準備ができたら再生を始める', () => {
    const page = loadPage();
    page.send(0.6, false);
    page.apiReady();
    page.events().onReady();
    expect(page.player.playVideo).toHaveBeenCalled();
    page.player.playVideo.mockClear();
    page.events().onStateChange({data: PlayerState.UNSTARTED, target: page.player});
    jest.advanceTimersByTime(300);
    expect(page.player.playVideo).toHaveBeenCalled();
  });
});
