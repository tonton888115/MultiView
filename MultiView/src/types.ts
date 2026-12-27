import type {DanmakuCommentStyle} from './danmakuEngine';

export type PlatformId = 'kick' | 'twitch' | 'youtube' | 'niconico' | 'twitcasting';
export type TabId = 'following' | 'ranking' | 'viewing' | 'settings';
export type LayoutMode = 'stacked' | 'grid';
export type PlaybackQuality = 'high' | 'economy';
export type NetworkType = 'wifi' | 'cellular' | 'other' | 'none';

export type StreamItem = {
  id: string;
  platform: PlatformId;
  channel: string;
};

export type AppSettings = {
  settingsVersion: number;
  showChat: boolean;
  showDanmaku: boolean;
  showEmotes: boolean;
  showViewerCount: boolean;
  playAudio: boolean;
  autoFollowRaids: boolean;
  blockWebAds: boolean;
  youtubePreferIframe: boolean;
  youtubeStableBuffer: boolean;
  layoutMode: LayoutMode;
  wifiQuality: PlaybackQuality;
  mobileQuality: PlaybackQuality;
  danmakuFontSize: number;
  danmakuSpeed: number;
  danmakuOpacity: number;
  danmakuMaxLines: number;
  danmakuMaxLength: number;
  /** 弾幕の絵文字の大きさ(1 = 文字の行の高さ。0.5〜2)。 */
  danmakuEmojiScale: number;
  niconicoLowLatency: boolean;
  showGiftEffects: boolean;
  giftSoundEnabled: boolean;
  niconicoShowGift: boolean;
  niconicoShowNicoad: boolean;
  niconicoShowNotification: boolean;
  autoEconomyOnManyStreams: boolean;
  platformOrder: PlatformId[];
};

export type PlaybackSource =
  | {
      kind: 'native';
      url: string;
      headers?: Record<string, string>;
      liveTargetOffsetMs?: number;
      label: string;
      status: string;
    }
  | {
      kind: 'youtube-iframe';
      videoId: string;
      label: string;
      status: string;
    }
  | {
      kind: 'web';
      url: string;
      label: string;
      status: string;
      reason?: string;
    }
  | {
      kind: 'error';
      label: string;
      status: string;
      reason: string;
      fallbackUrl?: string;
    };

export type Source = {
  label: string;
  platform: PlatformId;
  url: string;
};

export type DanmakuToken =
  | {
      kind: 'text';
      text: string;
    }
  | {
      kind: 'image';
      url: string;
      alt?: string;
    };

export type ChatEvent = {
  id: string;
  platform: PlatformId;
  author?: string;
  text: string;
  tokens: DanmakuToken[];
  superInfo?: string;
  highlighted?: boolean;
  /** ニコ生のコマンド(位置・大きさ・色・書体・半透明)。無ければ白・中・流れる。 */
  style?: DanmakuCommentStyle;
  createdAt: number;
};

export type NiconicoCommentSender = (text: string) => Promise<void>;

export type HandoffImportMode = 'replace' | 'append';
export type HandoffImporter = (streams: StreamItem[], settings: Partial<AppSettings>, mode: HandoffImportMode) => void;
