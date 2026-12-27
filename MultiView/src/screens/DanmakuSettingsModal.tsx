import React, {useEffect, useRef} from 'react';
import {Alert, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {DanmakuCanvas, type DanmakuCanvasHandle} from '../DanmakuOverlay';
import {defaultDanmakuSpeed, officialDanmakuFontSetting, officialDanmakuSpeedSetting} from '../danmakuEngine';
import {danmakuPreviewEmojiURLs} from '../danmakuPreviewEmoji';
import {makeChatEvent} from '../danmaku';
import {appSafeAreaEdges} from '../layout';
import {NumberSettingRow, SettingSwitch} from '../components/settingsRows';
import type {AppSettings, DanmakuToken} from '../types';

// コメント(弾幕)の見た目の設定(iOS の DanmakuSettingsController と同じ項目・範囲)。
// 上のプレビューに見本のコメントを配信と同じ部品で流し、値を変えるとすぐ反映する。
// 設定はコメントを出すたびに読まれるので、再生中の配信にもすぐ効く。

export const danmakuSettingDefaults: Pick<
  AppSettings,
  'danmakuSpeed' | 'danmakuFontSize' | 'danmakuOpacity' | 'danmakuEmojiScale' | 'danmakuMaxLines' | 'danmakuMaxLength' | 'showEmotes'
> = {
  danmakuSpeed: defaultDanmakuSpeed,
  danmakuFontSize: officialDanmakuFontSetting,
  danmakuOpacity: 0.9,
  danmakuEmojiScale: 1,
  danmakuMaxLines: 0,
  danmakuMaxLength: 0,
  showEmotes: true,
};

/** 設定一覧に出す今の値の要約(例: 速さ 70%・大きさ 100%)。 */
export function danmakuSettingsSummary(settings: AppSettings): string {
  const speed = Math.round((settings.danmakuSpeed / officialDanmakuSpeedSetting) * 100);
  const size = Math.round((settings.danmakuFontSize / officialDanmakuFontSetting) * 100);
  return `速さ ${speed}%・大きさ ${size}%${settings.showEmotes ? '' : '・絵文字なし'}`;
}

const sampleLines = [
  'わこつ', 'こんばんは！', '8888888', 'かわいい', '草', 'うおおおおお', 'それはそう', 'ナイス！',
  '初見です', 'きたああああ', 'えぐい', 'おつかれさま〜', '神回', 'いまのすごくない？', 'ｗｗｗｗｗ',
  'がんばれー！', '長めのコメントはこのくらいの速さで流れていきます',
];
// 絵文字入りの見本の文字(空は絵文字だけのコメント)。
const sampleEmojiWords = ['かわいい', '', 'ナイス', 'おめでとう', ''];

export function DanmakuSettingsModal({
  visible,
  settings,
  onSettings,
  onClose,
}: {
  visible: boolean;
  settings: AppSettings;
  onSettings: (patch: Partial<AppSettings>) => void;
  onClose: () => void;
}) {
  const canvasRef = useRef<DanmakuCanvasHandle>(null);
  const countRef = useRef(0);

  useEffect(() => {
    if (!visible) {
      return;
    }
    // 見本のコメント。普通の短いコメントを中心に、ときどき絵文字入り・長めのものを混ぜる(iOS と同じ)。
    const emitSample = () => {
      countRef.current += 1;
      const count = countRef.current;
      if (count % 6 === 4) {
        return; // 間隔に少しむらをつける
      }
      let text: string;
      let tokens: DanmakuToken[];
      if (count % 4 === 1) {
        const index = Math.floor(count / 4);
        const word = sampleEmojiWords[index % sampleEmojiWords.length];
        const emoji = (offset: number): DanmakuToken => ({
          kind: 'image',
          url: danmakuPreviewEmojiURLs[(index + offset) % danmakuPreviewEmojiURLs.length],
          alt: '絵文字',
        });
        text = word || '絵文字';
        tokens = word ? [{kind: 'text', text: word}, emoji(0)] : [emoji(0), emoji(1)];
      } else {
        text = sampleLines[count % sampleLines.length];
        tokens = [{kind: 'text', text}];
      }
      canvasRef.current?.emit(makeChatEvent('twitch', `preview:${count}`, text, tokens));
    };
    emitSample();
    const timer = setInterval(emitSample, 500);
    return () => clearInterval(timer);
  }, [visible]);

  const confirmReset = () => {
    Alert.alert('初期値に戻す', 'コメントの速さ・大きさ・絵文字などの設定を初期値に戻します。', [
      {text: 'キャンセル', style: 'cancel'},
      {text: '戻す', style: 'destructive', onPress: () => onSettings(danmakuSettingDefaults)},
    ]);
  };

  const percent = (value: number) => `${Math.round(value)}%`;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.container} edges={appSafeAreaEdges}>
        <View style={styles.header}>
          <TouchableOpacity onPress={onClose} style={styles.headerButton}>
            <Text style={styles.headerButtonText}>閉じる</Text>
          </TouchableOpacity>
          <Text style={styles.title}>コメントの表示</Text>
          <TouchableOpacity onPress={confirmReset} style={styles.headerButton}>
            <Text style={styles.headerButtonText}>初期値に戻す</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.previewWrap}>
          <View style={styles.preview}>
            <View style={[styles.backdrop, styles.backdropTop]} />
            <View style={[styles.backdrop, styles.backdropBottom]} />
            {visible && <DanmakuCanvas ref={canvasRef} settings={{...settings, showDanmaku: true}} />}
          </View>
        </View>
        <ScrollView contentContainerStyle={styles.rows}>
          <NumberSettingRow
            title="速さ"
            value={Math.round((settings.danmakuSpeed / officialDanmakuSpeedSetting) * 100)}
            min={30}
            max={200}
            step={10}
            formatValue={percent}
            onChange={value => onSettings({danmakuSpeed: (Math.round(value) / 100) * officialDanmakuSpeedSetting})}
          />
          <NumberSettingRow
            title="文字の大きさ"
            value={Math.round((settings.danmakuFontSize / officialDanmakuFontSetting) * 100)}
            min={60}
            max={200}
            step={10}
            formatValue={percent}
            onChange={value => onSettings({danmakuFontSize: (Math.round(value) / 100) * officialDanmakuFontSetting})}
          />
          <NumberSettingRow
            title="不透明度"
            value={Math.round(settings.danmakuOpacity * 100)}
            min={30}
            max={100}
            step={5}
            formatValue={percent}
            onChange={value => onSettings({danmakuOpacity: Math.round(value) / 100})}
          />
          <SettingSwitch title="絵文字・スタンプを表示" value={settings.showEmotes} onValueChange={value => onSettings({showEmotes: value})} />
          <NumberSettingRow
            title="絵文字の大きさ"
            value={Math.round((settings.danmakuEmojiScale ?? 1) * 100)}
            min={50}
            max={200}
            step={10}
            formatValue={percent}
            onChange={value => onSettings({danmakuEmojiScale: Math.round(value) / 100})}
          />
          <NumberSettingRow
            title="最大行数"
            value={settings.danmakuMaxLines}
            min={0}
            max={20}
            step={1}
            formatValue={value => (value === 0 ? '自動' : String(Math.round(value)))}
            onChange={value => onSettings({danmakuMaxLines: Math.round(value)})}
          />
          <NumberSettingRow
            title="最大文字数"
            value={settings.danmakuMaxLength}
            min={0}
            max={200}
            step={10}
            formatValue={value => (value === 0 ? '無制限' : String(Math.round(value)))}
            onChange={value => onSettings({danmakuMaxLength: Math.round(value)})}
          />
          <Text style={styles.note}>速さ・文字の大きさは 100% がニコ生公式アプリと同じです。速さの初期値は 70% です。</Text>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#05080a',
  },
  header: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
  },
  headerButton: {
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  headerButtonText: {
    color: '#7cc4ff',
    fontSize: 15,
    fontWeight: '700',
  },
  title: {
    color: '#f7f9fc',
    fontSize: 17,
    fontWeight: '800',
  },
  previewWrap: {
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  preview: {
    width: '100%',
    maxWidth: 640,
    aspectRatio: 16 / 9,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: '#29334a',
  },
  // 映像の代わりの背景。明るい所と暗い所があるので、文字の縁取りの見え方も分かる。
  backdrop: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
  backdropTop: {
    top: 0,
    height: '45%',
    backgroundColor: '#6b8cad',
  },
  backdropBottom: {
    bottom: 0,
    height: '30%',
    backgroundColor: '#0d0f17',
  },
  rows: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 32,
  },
  note: {
    color: '#93a1b3',
    fontSize: 12,
    marginTop: 12,
    lineHeight: 18,
  },
});
