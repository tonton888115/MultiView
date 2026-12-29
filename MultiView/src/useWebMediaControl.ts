import {useCallback, useEffect, useRef, type RefObject} from 'react';
import type {WebView} from 'react-native-webview';

// Web ページ(公式ページ・YouTube iframe)で再生しているときの音量・ミュート・一時停止の命令。
// window.mvSetVolume / mvPlay / mvPause は webFallbackScript と youtubeIframeHTML が用意する。
export function webMediaCommand(volume: number, muted: boolean, paused: boolean): string {
  const effectiveVolume = muted ? 0 : Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0));
  return `
      (function(){
        try { window.mvSetVolume && window.mvSetVolume(${effectiveVolume}); } catch(e) {}
        try { ${paused ? 'window.mvPause && window.mvPause();' : 'window.mvPlay && window.mvPlay();'} } catch(e) {}
        try {
          document.querySelectorAll('video,audio').forEach(function(media){
            media.muted=${effectiveVolume <= 0};
            media.volume=${effectiveVolume};
            ${paused ? 'media.pause();' : 'var p=media.play&&media.play(); if(p&&p.catch)p.catch(function(){});'}
          });
        } catch(e) {}
      })();
      true;
    `;
}

/**
 * Web ページの再生へ、今の音量・ミュート・一時停止を伝える。
 * target は今の WebView(作り直すと変わる値。null なら Web で再生していない)。
 * 値が変わったときに送るだけでは、WebView を作った直後(ページを読み込む前)の命令が
 * 読み込み後のページに届かないので、返す関数を WebView の onLoadEnd に渡して読み込みのたびに送り直す。
 */
export function useWebMediaControl(
  webRef: RefObject<WebView | null>,
  target: unknown,
  volume: number,
  muted: boolean,
  paused: boolean,
): () => void {
  const commandRef = useRef('');
  commandRef.current = webMediaCommand(volume, muted, paused);

  useEffect(() => {
    if (target == null) {
      return;
    }
    webRef.current?.injectJavaScript(commandRef.current);
  }, [target, volume, muted, paused, webRef]);

  return useCallback(() => {
    webRef.current?.injectJavaScript(commandRef.current);
  }, [webRef]);
}
