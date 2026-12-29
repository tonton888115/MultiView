import React, {useCallback, useRef, useState} from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {TextInput} from 'react-native';
import {defaultAuthState, mergeAuthUpdateSnapshot, type AuthCommit, type AuthState} from '../auth';
import {SettingsScreen} from '../screens/SettingsScreen';
import type {AppSettings} from '../types';

jest.mock('react-native-webview', () => ({WebView: () => null}));
jest.mock('react-native-safe-area-context', () => ({SafeAreaView: ({children}: {children: unknown}) => children}));

const settings: AppSettings = {
  settingsVersion: 4,
  showChat: false,
  showDanmaku: true,
  showEmotes: true,
  showViewerCount: true,
  playAudio: true,
  autoFollowRaids: false,
  blockWebAds: true,
  youtubePreferIframe: false,
  youtubeStableBuffer: true,
  layoutMode: 'stacked',
  wifiQuality: 'high',
  mobileQuality: 'economy',
  danmakuFontSize: 20,
  danmakuSpeed: 0.13,
  danmakuOpacity: 0.9,
  danmakuMaxLines: 0,
  danmakuMaxLength: 0,
  danmakuEmojiScale: 1,
  niconicoLowLatency: false,
  showGiftEffects: true,
  giftSoundEnabled: true,
  niconicoShowGift: true,
  niconicoShowNicoad: true,
  niconicoShowNotification: true,
  autoEconomyOnManyStreams: true,
  platformOrder: ['kick', 'twitch', 'youtube', 'niconico', 'twitcasting'],
};

type Pending = {resolve: () => void; reject: () => void};

// App.tsx の updateAuth と同じく、暗号化して保存し終わってから(=非同期で)親の auth を更新する。
// 保存の完了はテストが pending を1つずつ解決して進める。
function createHarness() {
  const pending: Pending[] = [];
  let latest: AuthState = defaultAuthState;
  function Harness() {
    const [auth, setAuth] = useState<AuthState>(defaultAuthState);
    const authRef = useRef(auth);
    const onAuth = useCallback<AuthCommit>((next, base, overwrite = []) => {
      return new Promise<AuthState>((resolve, reject) => {
        pending.push({
          resolve: () => {
            const merged = mergeAuthUpdateSnapshot(base, authRef.current, next, overwrite);
            authRef.current = merged;
            latest = merged;
            setAuth(merged);
            resolve(merged);
          },
          reject: () => reject(new Error('write failed')),
        });
      });
    }, []);
    return (
      <SettingsScreen
        settings={settings}
        onSettings={() => undefined}
        onMovePlatform={() => undefined}
        onClear={() => undefined}
        auth={auth}
        onAuth={onAuth}
        onLogin={() => undefined}
        pendingDeviceOAuth={null}
        onResumeDeviceOAuth={() => undefined}
        onCancelDeviceOAuth={() => undefined}
        onNiconicoLogin={() => undefined}
      />
    );
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<Harness />);
  });
  const input = (placeholder: string) =>
    renderer.root.findAll(node => node.type === TextInput && node.props.placeholder === placeholder)[0];
  const settle = async (index: number, ok = true) => {
    await act(async () => {
      if (ok) {
        pending[index].resolve();
      } else {
        pending[index].reject();
      }
    });
  };
  return {pending, input, settle, latest: () => latest, renderer};
}

describe('SettingsScreen auth inputs', () => {
  it('shows each typed character immediately and does not roll the field back while earlier saves finish', async () => {
    const harness = createHarness();
    act(() => harness.input('Kick Client ID').props.onChangeText('a'));
    act(() => harness.input('Kick Client ID').props.onChangeText('ab'));
    // 保存が終わる前でも、入力欄の値は打った文字に追いついている。
    expect(harness.input('Kick Client ID').props.value).toBe('ab');
    // 1回目('a')の保存が先に終わっても、入力欄を 'a' に戻さない(ネイティブ側の文字が消える原因)。
    await harness.settle(0);
    expect(harness.input('Kick Client ID').props.value).toBe('ab');
    await harness.settle(1);
    expect(harness.input('Kick Client ID').props.value).toBe('ab');
    expect(harness.latest().kick.config.clientId).toBe('ab');
    act(() => harness.renderer.unmount());
  });

  it('keeps an edit of one field when another field of the same service is edited before the first save finishes', async () => {
    const harness = createHarness();
    act(() => harness.input('Kick Client ID').props.onChangeText('id1'));
    act(() => harness.input('Redirect URI').props.onChangeText('https://example.test/cb'));
    await harness.settle(0);
    await harness.settle(1);
    expect(harness.latest().kick.config.clientId).toBe('id1');
    expect(harness.latest().kick.config.redirectURI).toBe('https://example.test/cb');
    expect(harness.input('Kick Client ID').props.value).toBe('id1');
    act(() => harness.renderer.unmount());
  });

  it('shows the saved value again when the save fails', async () => {
    const harness = createHarness();
    act(() => harness.input('Twitch Client ID').props.onChangeText('x'));
    await harness.settle(0, false);
    expect(harness.input('Twitch Client ID').props.value).toBe('');
    expect(harness.latest().twitch.config.clientId).toBe('');
    act(() => harness.renderer.unmount());
  });
});
