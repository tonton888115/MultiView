// iOS の DanmakuEngineChecks/main.swift と同じ確認を Android 側のエンジンにも行う。
import {DanmakuMetrics, DanmakuStage, danmakuItemX, defaultDanmakuSpeed, type DanmakuItem} from '../danmakuEngine';

function metrics(width: number, height: number, font = 20, speed = 0.13, maxLines = 0) {
  return DanmakuMetrics.fromSettings({width, height}, font, speed, maxLines);
}

const near = (a: number, b: number, tolerance = 0.0001) => Math.abs(a - b) <= tolerance;

describe('danmaku engine: sizes (official table)', () => {
  const landscape = metrics(640, 360);
  it('uses the official line counts', () => {
    expect(landscape.isLandscape).toBe(true);
    expect(near(landscape.lineHeight('medium'), 360 / 11.3)).toBe(true);
    expect(near(landscape.lineHeight('big'), 360 / 7.8)).toBe(true);
    expect(near(landscape.lineHeight('small'), 360 / 16.6)).toBe(true);
    expect(landscape.fontSize('medium')).toBe(25);
    expect(landscape.fontSize('big')).toBe(36);
    expect(landscape.fontSize('small')).toBe(17);
    const portrait = metrics(360, 640);
    expect(portrait.isLandscape).toBe(false);
    expect(portrait.fontSize('medium')).toBe(27);
    expect(portrait.fontSize('big')).toBe(39);
    expect(portrait.fontSize('small')).toBe(18);
  });

  it('scales with the stage height and the font setting', () => {
    expect(near(metrics(320, 180).lineHeight() * 2, landscape.lineHeight())).toBe(true);
    expect(near(metrics(640, 360, 30).lineHeight(), landscape.lineHeight() * 1.5)).toBe(true);
    expect(near(metrics(640, 360, 100).lineHeight(), landscape.lineHeight() * 2)).toBe(true);
    expect(near(metrics(640, 360, 1).lineHeight(), landscape.lineHeight() * 0.6)).toBe(true);
  });
});

describe('danmaku engine: stage and flow', () => {
  const landscape = metrics(640, 360);
  it('matches the 4:3 stage and timings', () => {
    expect(near(landscape.flowStageWidth, 480)).toBe(true);
    expect(near(landscape.flowStageRight, 560)).toBe(true);
    expect(near(metrics(400, 300).flowStageWidth, 400)).toBe(true);
    expect(near(metrics(360, 640).flowStageWidth, 360)).toBe(true);
    expect([landscape.flowDuration, landscape.flowLead, landscape.fixedDuration]).toEqual([6, 1, 3]);
  });

  it('crosses the stage in 4 seconds, longer comments faster', () => {
    const stage = new DanmakuStage(landscape);
    const lineHeight = landscape.lineHeight();
    const placed = stage.add('flow', 100, lineHeight, 10);
    const item = placed.item;
    expect(item.y).toBe(0);
    expect(placed.overflowed).toBe(false);
    expect(near(item.speed, 145)).toBe(true);
    expect(near(danmakuItemX(item, 10), 705)).toBe(true);
    expect(near(danmakuItemX(item, 11), 560)).toBe(true);
    expect(near(danmakuItemX(item, 15) + 100, 80)).toBe(true);
    expect(danmakuItemX(item, 16) + 100).toBeLessThan(0);
    expect(item.endTime).toBe(16);
    const long = stage.add('flow', 800, lineHeight, 10).item;
    expect(near(long.speed, 320)).toBe(true);
  });

  it('applies the speed setting, including the 70% default', () => {
    const fast = metrics(640, 360, 20, 0.26);
    expect(fast.flowDuration).toBe(3);
    expect(fast.flowLead).toBe(0.5);
    expect(near(new DanmakuStage(fast).add('flow', 100, 30, 0).item.speed, 290)).toBe(true);
    const slow = metrics(640, 360, 20, defaultDanmakuSpeed);
    expect(near(slow.flowDuration, 6 / 0.7)).toBe(true);
    const item = new DanmakuStage(slow).add('flow', 100, 30, 0).item;
    expect(near(item.speed, 145 * 0.7)).toBe(true);
    expect(near(danmakuItemX(item, 1 / 0.7), 560)).toBe(true);
  });

  it('stacks taller (big emoji) comments by their own height', () => {
    const stage = new DanmakuStage(landscape);
    const lineHeight = landscape.lineHeight();
    const tall = stage.add('flow', 200, lineHeight * 1.5, 0).item;
    const normal = stage.add('flow', 200, lineHeight, 0).item;
    expect(tall.y).toBe(0);
    expect(near(normal.y, lineHeight * 1.5 + DanmakuStage.rowMargin)).toBe(true);
  });
});

describe('danmaku engine: rows', () => {
  const landscape = metrics(640, 360);
  const lineHeight = landscape.lineHeight();
  const step = lineHeight + DanmakuStage.rowMargin;

  it('fills from the top and reuses a row once it is clear', () => {
    const stage = new DanmakuStage(landscape);
    expect(stage.add('flow', 200, lineHeight, 0).item.y).toBe(0);
    expect(near(stage.add('flow', 200, lineHeight, 0).item.y, step)).toBe(true);
    expect(near(stage.add('flow', 200, lineHeight, 0).item.y, step * 2)).toBe(true);
    expect(near(stage.add('flow', 200, lineHeight, 1.0).item.y, step * 3)).toBe(true);
    expect(stage.add('flow', 200, lineHeight, 1.2).item.y).toBe(0);
  });

  it('does not let a faster comment catch up in the same row', () => {
    const stage = new DanmakuStage(landscape);
    stage.add('flow', 50, lineHeight, 0);
    expect(stage.add('flow', 1000, lineHeight, 1.0).item.y).toBeGreaterThan(0);
    const later = new DanmakuStage(landscape);
    later.add('flow', 50, lineHeight, 0);
    expect(later.add('flow', 1000, lineHeight, 2.8).item.y).toBe(0);
  });

  it('stacks fixed comments from the top and the bottom separately', () => {
    const stage = new DanmakuStage(landscape);
    const top1 = stage.add('top', 300, lineHeight, 0).item;
    const top2 = stage.add('top', 300, lineHeight, 0.5).item;
    const bottom1 = stage.add('bottom', 300, lineHeight, 0).item;
    const bottom2 = stage.add('bottom', 300, lineHeight, 0.5).item;
    const flow = stage.add('flow', 300, lineHeight, 0.5).item;
    expect(top1.y).toBe(0);
    expect(near(top2.y, step)).toBe(true);
    expect(near(bottom1.y, 360 - lineHeight)).toBe(true);
    expect(near(bottom2.y, 360 - lineHeight - step)).toBe(true);
    expect(flow.y).toBe(0);
    expect(near(danmakuItemX(top1, 2), 170)).toBe(true);
    expect(top1.endTime).toBe(3);
    expect(stage.add('top', 300, lineHeight, 3.2).item.y).toBe(0);
  });

  it('never drops: overflow goes to a random height inside the area', () => {
    const stage = new DanmakuStage(landscape);
    stage.randomUnit = () => 0.5;
    const rows = new Set<number>();
    for (let index = 0; index < 11; index += 1) {
      const placed = stage.add('flow', 600, lineHeight, 0);
      expect(placed.overflowed).toBe(false);
      expect(placed.item.y + lineHeight).toBeLessThanOrEqual(360);
      rows.add(Math.round(placed.item.y * 100));
    }
    expect(rows.size).toBe(11);
    const extra = stage.add('flow', 600, lineHeight, 0);
    expect(extra.overflowed).toBe(true);
    expect(near(extra.item.y, (360 - lineHeight) / 2)).toBe(true);
    expect(stage.items).toHaveLength(12);
  });

  it('keeps comments inside the max-lines area', () => {
    const limited = metrics(640, 360, 20, 0.13, 3);
    expect(near(limited.areaHeight, limited.lineHeight() * 3)).toBe(true);
    const stage = new DanmakuStage(limited);
    stage.randomUnit = () => 0.999;
    for (let index = 0; index < 6; index += 1) {
      const {item} = stage.add('flow', 600, limited.lineHeight(), 0);
      expect(item.y).toBeGreaterThanOrEqual(0);
      expect(item.y + limited.lineHeight()).toBeLessThanOrEqual(limited.areaHeight + 0.0001);
    }
  });

  it('shows at most 50 and evicts the oldest', () => {
    const stage = new DanmakuStage(landscape);
    const ids: number[] = [];
    const evicted: number[] = [];
    for (let index = 0; index < 60; index += 1) {
      const placed = stage.add('flow', 80, 30, index * 0.01);
      ids.push(placed.item.id);
      evicted.push(...placed.evictedIds);
    }
    expect(stage.items).toHaveLength(DanmakuStage.maxDisplayCount);
    expect(evicted).toEqual(ids.slice(0, 10));
  });

  it('removes finished comments after their duration', () => {
    const stage = new DanmakuStage(landscape);
    const {item} = stage.add('flow', 80, 30, 0);
    expect(stage.removeFinished(5.9)).toEqual([]);
    expect(stage.removeFinished(6.0)).toEqual([item.id]);
  });
});

describe('danmaku engine: continuous flow never overlaps within a row', () => {
  // 毎回同じ並びになる乱数。
  function generator(seed: number) {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
  }

  const cases: Array<[number, number, number, number]> = [
    [640, 360, 0.13, 0],
    [180, 150, 0.13, 0],
    [360, 640, 0.13, 0],
    [640, 360, defaultDanmakuSpeed, 4],
    [180, 150, defaultDanmakuSpeed, 4],
  ];
  it.each(cases)('%dx%d speed %f tallEvery %d', (width, height, speed, tallEvery) => {
    const random = generator(20261116 + width + height);
    const current = DanmakuMetrics.fromSettings({width, height}, 20, speed, 0);
    const stage = new DanmakuStage(current);
    stage.randomUnit = () => 0.3;
    const lineHeight = current.lineHeight();
    const placed: Array<{item: DanmakuItem; overflowed: boolean}> = [];
    let time = 0;
    while (time < 60) {
      time += random() * 0.66;
      const itemWidth = width * (0.05 + random() * 1.4);
      const itemHeight = tallEvery > 0 && (placed.length + 1) % tallEvery === 0 ? lineHeight * 1.5 : lineHeight;
      const result = stage.add('flow', itemWidth, itemHeight, time);
      placed.push({item: result.item, overflowed: result.overflowed});
    }
    const lead = current.flowLead;
    let collisions = 0;
    placed.forEach((entry, index) => {
      if (entry.overflowed) {
        return;
      }
      const a = entry.item;
      for (const other of placed.slice(0, index)) {
        if (other.overflowed) {
          continue;
        }
        const b = other.item;
        if (!(a.y < b.y + b.height && b.y < a.y + a.height)) {
          continue;
        }
        const from = Math.max(a.startTime, b.startTime) + lead;
        const to = Math.min(a.endTime, b.endTime) - lead;
        if (from > to) {
          continue;
        }
        for (let step = 0; step <= 20; step += 1) {
          const moment = from + ((to - from) * step) / 20;
          const ax = danmakuItemX(a, moment);
          const bx = danmakuItemX(b, moment);
          if (ax < bx + b.width - 0.0001 && bx < ax + a.width - 0.0001) {
            collisions += 1;
            break;
          }
        }
      }
    });
    expect(collisions).toBe(0);
    expect(placed.every(entry => entry.item.y >= -0.0001 && entry.item.y + entry.item.height <= height + 0.0001)).toBe(true);
  });
});
