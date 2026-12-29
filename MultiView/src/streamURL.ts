import type {PlatformId} from './types';

const kickNonStreamPaths = new Set([
  'browse',
  'categories',
  'category',
  'following',
  'search',
  'clips',
  'about',
  'help',
  'dashboard',
  'messages',
  'settings',
  'subscriptions',
  'login',
  'signup',
  'auth',
  'oauth',
]);

const twitchNonStreamPaths = new Set([
  'directory',
  'videos',
  'login',
  'signup',
  'p',
  'settings',
  'subscriptions',
  'wallet',
  'drops',
  'u',
  'downloads',
  'jobs',
  'privacy',
  'terms',
  'turbo',
  'store',
  // 検索ページ(twitch.tv/search?term=…)。フォロー/ランキングのタブはタップしたリンクを全部
  // 渡してくるので、ここに無いと「search」という配信が追加されてしまう。
  'search',
]);

// popout/NAME/chat や moderator/NAME のように、チャンネル名が2番目に来るパス。
const twitchChannelSecondPaths = new Set(['popout', 'moderator', 'embed']);

function stripWww(host: string): string {
  return host.replace(/^www\./, '').toLowerCase();
}

// 'notyoutube.com' や 'youtube.com.example.net' を YouTube と見なさないよう、部分一致にしない。
export function isYouTubeHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'youtube.com' || host.endsWith('.youtube.com');
}

function isNiconicoLiveHost(host: string): boolean {
  return host === 'live.nicovideo.jp' || host.endsWith('.live.nicovideo.jp');
}

// 'twitch.tv/xqc' のように https:// なしで貼られた URL。そのままだとチャンネル名として
// 'twitch.tv/xqc' が保存され、コメント接続や視聴者数が 'twitch.tv' を相手にしてしまう。
const schemelessStreamHost = /^(?:(?:www|m|sp)\.)?(?:twitch\.tv|kick\.com|youtube\.com|youtu\.be|live\.nicovideo\.jp|twitcasting\.tv)\//i;

// 'https://…' のようにスキームがある、または 'twitch.tv/…' のように配信サイトの URL を
// スキームなしで貼ったもの。チャンネル名・番組ID・'channel/UC…' には当てはまらない。
const knownStreamHostOnly = /^(?:(?:www|m|sp)\.)?(?:twitch\.tv|kick\.com|youtube\.com|youtu\.be|live\.nicovideo\.jp|twitcasting\.tv)$/i;

export function looksLikeURL(raw: string): boolean {
  const trimmed = raw.trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || schemelessStreamHost.test(trimmed) || knownStreamHostOnly.test(trimmed);
}

export function parseStreamURL(raw: string): {platform: PlatformId; channel: string} | null {
  try {
    const trimmed = raw.trim();
    const url = new URL(schemelessStreamHost.test(trimmed) ? `https://${trimmed}` : trimmed);
    const host = stripWww(url.hostname);
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);

    if (host === 'live-info.soraweb.net') {
      const linked = url.searchParams.get('link');
      if (linked) {
        const parsed = parseStreamURL(linked);
        if (parsed) {
          return parsed;
        }
      }
      const site = url.searchParams.get('site');
      const liveNo = url.searchParams.get('liveNo');
      if (site === 'nico' && liveNo) {
        return {platform: 'niconico', channel: liveNo.startsWith('lv') ? liveNo : `lv${liveNo}`};
      }
    }

    if (host === 'kick.com' && parts[0] && !kickNonStreamPaths.has(parts[0])) {
      return {platform: 'kick', channel: parts[0]};
    }
    if ((host === 'twitch.tv' || host === 'm.twitch.tv') && parts[0] && twitchChannelSecondPaths.has(parts[0].toLowerCase())) {
      return parts[1] ? {platform: 'twitch', channel: parts[1]} : null;
    }
    if ((host === 'twitch.tv' || host === 'm.twitch.tv') && parts[0] && !twitchNonStreamPaths.has(parts[0])) {
      return {platform: 'twitch', channel: parts[0]};
    }
    if (isYouTubeHost(host)) {
      const videoId = url.searchParams.get('v');
      if (videoId) {
        return {platform: 'youtube', channel: videoId};
      }
      if (['live', 'embed', 'shorts'].includes(parts[0]) && parts[1]) {
        return {platform: 'youtube', channel: parts[1]};
      }
      // /@handle/live や /channel/UC…/featured のタブ部分まで含めると、解決用の URL が壊れる。
      if (parts[0]?.startsWith('@')) {
        return {platform: 'youtube', channel: parts[0]};
      }
      if (['channel', 'c', 'user'].includes(parts[0]) && parts[1]) {
        return {platform: 'youtube', channel: `${parts[0]}/${parts[1]}`};
      }
    }
    if (host === 'youtu.be' && parts[0]) {
      return {platform: 'youtube', channel: parts[0]};
    }
    if (isNiconicoLiveHost(host) && parts[0] === 'watch' && parts[1]) {
      return {platform: 'niconico', channel: parts.slice(1).join('/')};
    }
    // indexcaslist.php や streamserver.php のような .php のページはサイトのページで、
    // ユーザーではない。フォロー/ランキングのタブでタップしても配信として追加しない。
    if (host === 'twitcasting.tv' && parts[0] && parts[0] !== 'search' && !/\.php$/i.test(parts[0])) {
      return {platform: 'twitcasting', channel: parts[0]};
    }
  } catch {
    return null;
  }
  return null;
}
