// コメント(弾幕)の配置エンジン。iOS の DanmakuEngine.swift をそのまま移したもの。
// 描画はしない(計算だけ)。DanmakuOverlay と設定画面のプレビューがこれを使うので、
// どこに出しても同じ大きさ・速さ・段の決め方になる。
//
// 規則はニコ生公式アプリのコメント描画(iOS 側で解析済み)と同じ:
//  - 大きさ: 行の高さ = 画面の高さ ÷ 行数。行数は横長の画面で 中 11.3 / 大 7.8 / 小 16.6、
//    縦長の画面で 中 18.8 / 大 13.0 / 小 27.7。文字の大きさ = 行の高さ × 0.8 (切り捨て)。
//  - 流れるコメント: 表示は 6 秒。4:3 の「舞台」の幅＋自分の幅を、前後 1 秒を除いた 4 秒で横切る
//    (長いコメントほど速い)。16:9 の画面では画面の右外から入って左外へ抜ける。
//  - 上/下に固定するコメント: 左右中央に 3 秒表示。上固定は上から、下固定は下から積む。
//  - 段の決め方: 表示中の同じ種類のコメントを上から順に見て、縦に重なり、かつ横にもぶつかる
//    (後から来た方が舞台に入る時点か、先に終わる方が舞台を出る時点で重なる)ものがあれば、その下
//    (下固定はその上)へずらす。領域に収まらなくなったらランダムな高さに置く(捨てない)。
//  - 同時に表示するのは 50 件まで。超えたら一番古いものから消す。
// アプリの設定は、文字サイズ 20・速度 0.13 を公式相当(100%)として、その比率で効かせる
// (アプリの速度の初期値は 70%。defaultDanmakuSpeed)。

export type DanmakuSize = 'medium' | 'big' | 'small';
export type DanmakuPosition = 'flow' | 'top' | 'bottom';

/** 100% に当たる設定値(ニコ生公式アプリと同じ大きさ・速さ)。 */
export const officialDanmakuFontSetting = 20;
export const officialDanmakuSpeedSetting = 0.13;
/** 速さの初期値。公式の速さはマルチ表示の小さなタイルでは速く感じるので 70%(iOS と同じ)。 */
export const defaultDanmakuSpeed = officialDanmakuSpeedSetting * 0.7;

export type StageSize = {width: number; height: number};

export class DanmakuMetrics {
  readonly stageSize: StageSize;
  readonly fontScale: number;
  readonly speedScale: number;
  readonly maxLines: number;

  constructor(stageSize: StageSize, fontScale: number, speedScale: number, maxLines: number) {
    this.stageSize = stageSize;
    this.fontScale = fontScale;
    this.speedScale = speedScale;
    this.maxLines = maxLines;
  }

  static fromSettings(stageSize: StageSize, fontSetting: number, speedSetting: number, maxLines: number): DanmakuMetrics {
    return new DanmakuMetrics(
      stageSize,
      Math.min(2.0, Math.max(0.6, fontSetting / officialDanmakuFontSetting)),
      Math.min(3.0, Math.max(0.2, speedSetting / officialDanmakuSpeedSetting)),
      Math.max(0, Math.round(maxLines)),
    );
  }

  equals(other: DanmakuMetrics): boolean {
    return this.stageSize.width === other.stageSize.width
      && this.stageSize.height === other.stageSize.height
      && this.fontScale === other.fontScale
      && this.speedScale === other.speedScale
      && this.maxLines === other.maxLines;
  }

  /** 設定はそのままで、領域の大きさだけ変えたもの。 */
  resized(stageSize: StageSize): DanmakuMetrics {
    return new DanmakuMetrics(stageSize, this.fontScale, this.speedScale, this.maxLines);
  }

  get isLandscape(): boolean {
    return this.stageSize.width >= this.stageSize.height;
  }

  /** 画面の高さに入る行数(設定の文字サイズが公式相当の時)。 */
  static linesPerHeight(landscape: boolean, size: DanmakuSize): number {
    switch (size) {
      case 'big':
        return landscape ? 7.8 : 13.0;
      case 'small':
        return landscape ? 16.6 : 27.7;
      default:
        return landscape ? 11.3 : 18.8;
    }
  }

  /** 1 行の高さ。コメントを積む時の 1 段の高さでもある。 */
  lineHeight(size: DanmakuSize = 'medium'): number {
    return (this.stageSize.height / DanmakuMetrics.linesPerHeight(this.isLandscape, size)) * this.fontScale;
  }

  /** 文字の大きさ。 */
  fontSize(size: DanmakuSize = 'medium'): number {
    return Math.max(6, Math.floor(this.lineHeight(size) * 0.8));
  }

  get areaTop(): number {
    return 0;
  }

  /** コメントを置ける領域の高さ(設定の最大行数があれば、上からその行数ぶん)。 */
  get areaHeight(): number {
    if (this.maxLines <= 0) {
      return this.stageSize.height;
    }
    return Math.min(this.stageSize.height, this.maxLines * this.lineHeight('medium'));
  }

  /** 流れる速さを決める「舞台」の幅(横長の画面は 4:3、縦長の画面は 9:16 の幅まで)。 */
  get flowStageWidth(): number {
    const {width, height} = this.stageSize;
    return Math.min(width, this.isLandscape ? (height * 4) / 3 : (height * 9) / 16);
  }

  /** 舞台の右端の x(舞台は画面の左右中央にある)。 */
  get flowStageRight(): number {
    return this.flowStageWidth + (this.stageSize.width - this.flowStageWidth) / 2;
  }

  /** 流れるコメントの表示時間(公式は 6 秒)。 */
  get flowDuration(): number {
    return 6 / this.speedScale;
  }

  /** 舞台に入るまで・舞台を出てからの時間(公式は 1 秒ずつ)。 */
  get flowLead(): number {
    return 1 / this.speedScale;
  }

  /** 固定コメントの表示時間(公式は 3 秒)。 */
  get fixedDuration(): number {
    return 3;
  }
}

/** 表示中のコメント 1 件(配置済み)。時刻は秒。 */
export type DanmakuItem = {
  id: number;
  position: DanmakuPosition;
  width: number;
  height: number;
  startTime: number;
  endTime: number;
  y: number;
  /** startTime での左端の x。 */
  startX: number;
  /** 1 秒に左へ進む量(固定コメントは 0)。 */
  speed: number;
};

/** 時刻 time での左端の x。 */
export function danmakuItemX(item: DanmakuItem, time: number): number {
  return item.startX - item.speed * (time - item.startTime);
}

export type DanmakuPlacement = {
  item: DanmakuItem;
  /** 上限(50 件)を超えたため消すコメント。 */
  evictedIds: number[];
  /** 空いた段が無く、ランダムな高さに置いた。 */
  overflowed: boolean;
};

/** 1 つの表示領域(タイル 1 枚)に出ているコメントの状態。 */
export class DanmakuStage {
  static readonly maxDisplayCount = 50;
  static readonly rowMargin = 0.1;

  metrics: DanmakuMetrics;
  /** 表示中のコメント(古い順)。 */
  items: DanmakuItem[] = [];
  private nextId = 1;
  /** 0 以上 1 未満の乱数。空きが無い時の高さ決めに使う(検証では差し替える)。 */
  randomUnit: () => number = Math.random;

  constructor(metrics: DanmakuMetrics) {
    this.metrics = metrics;
  }

  update(metrics: DanmakuMetrics): void {
    this.metrics = metrics;
  }

  removeFinished(now: number): number[] {
    const removed: number[] = [];
    this.items = this.items.filter(item => {
      if (item.endTime <= now) {
        removed.push(item.id);
        return false;
      }
      return true;
    });
    return removed;
  }

  remove(id: number): void {
    this.items = this.items.filter(item => item.id !== id);
  }

  clear(): void {
    this.items = [];
  }

  /** コメントを 1 件出す。width/height は配置に使う大きさ(高さ = 1 行の高さ、絵文字を大きくしたコメントはその高さ)。 */
  add(position: DanmakuPosition, width: number, height: number, now: number): DanmakuPlacement {
    this.removeFinished(now);
    const metrics = this.metrics;
    const duration = position === 'flow' ? metrics.flowDuration : metrics.fixedDuration;
    let startX: number;
    let speed: number;
    if (position === 'flow') {
      const lead = metrics.flowLead;
      const crossing = Math.max(lead, duration - 2 * lead);
      speed = (metrics.flowStageWidth + width) / crossing;
      startX = metrics.flowStageRight + speed * lead;
    } else {
      speed = 0;
      startX = (metrics.stageSize.width - width) / 2;
    }
    const item: DanmakuItem = {
      id: this.nextId,
      position,
      width,
      height,
      startTime: now,
      endTime: now + duration,
      y: 0,
      startX,
      speed,
    };
    this.nextId += 1;
    const row = this.rowPosition(item, now);
    item.y = row.y;
    this.items.push(item);
    const evictedIds: number[] = [];
    while (this.items.length > DanmakuStage.maxDisplayCount) {
      const oldest = this.items.shift();
      if (oldest) {
        evictedIds.push(oldest.id);
      }
    }
    return {item, evictedIds, overflowed: row.overflowed};
  }

  private rowPosition(item: DanmakuItem, now: number): {y: number; overflowed: boolean} {
    const top = this.metrics.areaTop;
    const areaHeight = this.metrics.areaHeight;
    const height = item.height;
    const others = this.items.filter(other => other.position === item.position && other.endTime > now);
    if (item.position === 'bottom') {
      let y = top + areaHeight - height;
      if (areaHeight < height) {
        return {y, overflowed: false};
      }
      const sorted = others.slice().sort((a, b) => b.y + b.height - (a.y + a.height));
      for (const other of sorted) {
        if (!overlaps(y, height, other.y, other.height)) {
          continue;
        }
        y = other.y - height - DanmakuStage.rowMargin;
        if (y < top || top + areaHeight < y + height) {
          return {y: this.randomRow(height), overflowed: true};
        }
      }
      return {y, overflowed: false};
    }
    if (areaHeight < height) {
      return {y: item.position === 'flow' ? top + (areaHeight - height) / 2 : top, overflowed: false};
    }
    let y = top;
    const sorted = others.slice().sort((a, b) => a.y + a.height - (b.y + b.height));
    for (const other of sorted) {
      if (!overlaps(y, height, other.y, other.height)) {
        continue;
      }
      if (item.position === 'flow' && !this.collides(item, other)) {
        continue;
      }
      y = other.y + other.height + DanmakuStage.rowMargin;
      if (y < top || top + areaHeight < y + height) {
        return {y: this.randomRow(height), overflowed: true};
      }
    }
    return {y, overflowed: false};
  }

  // 流れるコメント同士が横にぶつかるか。後から来た方が舞台に入る時点と、先に終わる方が舞台を出る
  // 時点の 2 回だけ調べる(どちらも等速なので、その間は調べなくてよい)。
  private collides(a: DanmakuItem, b: DanmakuItem): boolean {
    const lead = this.metrics.flowLead;
    const entering = Math.max(a.startTime, b.startTime) + lead;
    if (overlaps(danmakuItemX(a, entering), a.width, danmakuItemX(b, entering), b.width)) {
      return true;
    }
    const leaving = Math.min(a.endTime, b.endTime) - lead;
    return overlaps(danmakuItemX(a, leaving), a.width, danmakuItemX(b, leaving), b.width);
  }

  private randomRow(height: number): number {
    const room = this.metrics.areaHeight - height;
    if (room <= 0) {
      return this.metrics.areaTop;
    }
    return this.metrics.areaTop + this.randomUnit() * room;
  }
}

// 区間 [start1, start1+length1) と [start2, start2+length2) が重なるか(端が接するだけなら重ならない)。
function overlaps(start1: number, length1: number, start2: number, length2: number): boolean {
  return start1 < start2 + length2 && start2 < start1 + length1;
}

/** コメント 1 件の見た目(ニコ生のコマンド)。何も無ければ「白・中サイズ・流れる」。 */
export type DanmakuCommentStyle = {
  size?: DanmakuSize;
  position?: DanmakuPosition;
  /** 文字色 '#rrggbb'。無ければ白。 */
  color?: string;
  fontFace?: 'standard' | 'mincho' | 'gothic';
  translucent?: boolean;
};

/** コメントの見た目の寸法(iOS の DanmakuAppearance と同じ規則)。 */
export type DanmakuAppearance = {
  fontSize: number;
  lineHeight: number;
  imageSide: number;
  imageGap: number;
  borderWidth: number;
  horizontalPadding: number;
  cornerRadius: number;
  shadowRadius: number;
  shadowOffset: number;
  textColor: string;
  shadowColor: string;
  opacity: number;
};

export function danmakuAppearance(
  metrics: DanmakuMetrics,
  style: DanmakuCommentStyle,
  highlighted: boolean,
  opacity: number,
  emojiScale = 1,
  scale = 1,
): DanmakuAppearance {
  const size = style.size ?? 'medium';
  const fontSize = Math.max(6, Math.floor(metrics.fontSize(size) * scale));
  const lineHeight = Math.max(fontSize, metrics.lineHeight(size) * scale);
  const unit = fontSize / 20;
  const textColor = normalizeHexColor(style.color) ?? '#ffffff';
  const shadowColor = isDarkColor(textColor) ? '#ffffff' : '#000000';
  const imageSide = lineHeight * Math.min(2, Math.max(0.5, emojiScale));
  const borderWidth = highlighted ? Math.max(1, Math.round(2 * unit)) : 0;
  return {
    fontSize,
    lineHeight,
    imageSide,
    imageGap: Math.max(1, Math.round(3 * unit)),
    borderWidth,
    horizontalPadding: highlighted ? borderWidth + Math.round(6 * unit) : 0,
    cornerRadius: highlighted ? Math.max(2, Math.round(4 * unit)) : 0,
    shadowRadius: Math.max(1, fontSize * 0.1),
    shadowOffset: Math.max(0.5, fontSize * 0.05),
    textColor,
    shadowColor,
    opacity: Math.min(1, Math.max(0, opacity)) * (style.translucent ? 0.5 : 1),
  };
}

/** 配置の箱の高さ。絵文字を行の高さより大きくした時は、絵文字の入ったコメントだけ背が高くなる。 */
export function danmakuBoxHeight(appearance: DanmakuAppearance, containsImage: boolean): number {
  return containsImage ? Math.max(appearance.lineHeight, appearance.imageSide) : appearance.lineHeight;
}

function normalizeHexColor(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  return match ? `#${match[1].toLowerCase()}` : null;
}

function isDarkColor(hex: string): boolean {
  const value = parseInt(hex.slice(1), 16);
  const red = ((value >> 16) & 0xff) / 255;
  const green = ((value >> 8) & 0xff) / 255;
  const blue = (value & 0xff) / 255;
  return red * 0.299 + green * 0.587 + blue * 0.114 < 0.2;
}

/** ニコ生の名前つきの色(Chat.modifier の番号順)。 */
export const niconicoNamedColors = [
  '#ffffff', '#ff0000', '#ff8080', '#ffc000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#c000ff', '#000000',
  '#cccc99', '#cc0033', '#ff33cc', '#ff6600', '#999900', '#00cc66', '#00cccc', '#3399ff', '#6633cc', '#666666',
];
