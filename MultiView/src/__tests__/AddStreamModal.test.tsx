import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {Alert, Text, TextInput, TouchableOpacity} from 'react-native';
import {AddStreamModal} from '../screens/AddStreamModal';
import {makeStream} from '../playback';
import {parseStreamURL} from '../streamURL';
import type {AppSettings, PlatformId} from '../types';

jest.mock('react-native-safe-area-context', () => ({SafeAreaView: ({children}: {children: unknown}) => children}));

const settings = {platformOrder: ['kick', 'twitch', 'youtube', 'niconico', 'twitcasting']} as unknown as AppSettings;

// App.tsx の addStream と同じ: URL として読めればその配信、読めなければ入力をそのままチャンネル名にする。
function addedStream(platform: PlatformId, raw: string) {
  const fromURL = parseStreamURL(raw);
  return fromURL ? makeStream(fromURL.platform, fromURL.channel) : makeStream(platform, raw);
}

function submit(text: string, platformLabel?: string) {
  const onAdd = jest.fn();
  const onClose = jest.fn();
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<AddStreamModal visible settings={settings} onClose={onClose} onAdd={onAdd} />);
  });
  if (platformLabel) {
    const pill = renderer.root.findAll(node => node.type === Text && node.props.children === platformLabel)[0];
    let target: TestRenderer.ReactTestInstance | null = pill;
    while (target && typeof target.props.onPress !== 'function') {
      target = target.parent;
    }
    act(() => target!.props.onPress());
  }
  act(() => renderer.root.findByType(TextInput).props.onChangeText(text));
  const button = renderer.root
    .findAllByType(TouchableOpacity)
    .find(node => node.findAll(child => child.type === Text && child.props.children === '追加').length > 0)!;
  act(() => button.props.onPress());
  const value = renderer.root.findByType(TextInput).props.value;
  act(() => renderer.unmount());
  return {onAdd, onClose, value};
}

describe('AddStreamModal', () => {
  let alertSpy: jest.SpyInstance;
  beforeEach(() => {
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  });
  afterEach(() => {
    alertSpy.mockRestore();
  });

  // 配信ページではない URL(Twitch のディレクトリ、YouTube のトップ、壊れた %、ほかのサイト)は、
  // そのまま渡すと URL 全体がチャンネル名の配信として追加され、再生もコメントも失敗するタブになる。
  it.each([
    ['https://www.twitch.tv/directory', 'Twitch'],
    ['twitch.tv/search?term=abc', 'Twitch'],
    ['https://www.youtube.com/', 'YouTube'],
    ['https://kick.com/%E0%A4%A', 'Kick'],
    ['https://example.com/someone', 'Kick'],
  ])('does not add %s as a channel name', (text, label) => {
    expect(addedStream('twitch', text).channel).toBe(text);
    const {onAdd, onClose, value} = submit(text, label);
    expect(onAdd).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    // 入力は残して直せるようにする。
    expect(value).toBe(text);
  });

  it.each([
    ['xqc', 'Twitch'],
    ['https://www.twitch.tv/xqc', 'Twitch'],
    ['twitch.tv/xqc', 'Twitch'],
    ['@LofiGirl', 'YouTube'],
    ['channel/UCSJ4gkVC6NrvII8umztf0Ow', 'YouTube'],
    ['https://youtu.be/jfKfPfyJRdk', 'YouTube'],
    ['lv123456789', 'ニコ生'],
    ['c:someone', 'ツイキャス'],
  ])('still adds %s', (text, label) => {
    const {onAdd, onClose} = submit(text, label);
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0][1]).toBe(text);
    expect(onClose).toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });
});
