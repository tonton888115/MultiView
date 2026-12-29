import {useMemo, useRef, useState} from 'react';
import {LayoutAnimation, PanResponder} from 'react-native';

type ReorderDragOptions = {
  index: number;
  count: number;
  columns: number;
  cellLayout: {width: number; height: number};
  onMove: (index: number, target: number) => void;
  onInteract: () => void;
};

// 視聴タブのセルの置き場所(半分の幅のセル1つを 1×1 とした単位)。
type ReorderSlot = {x: number; y: number; width: number; height: number};

// 視聴タブのセルの並び(App.tsx の gridSlots と同じ規則)。2列のときは2列で詰め、本数が偶数なら
// 末尾2本、奇数なら末尾1本を全幅(縦も2倍)で縦に積む(iOS と同じ)。
export function reorderSlots(count: number, columns: number): ReorderSlot[] {
  if (columns !== 2) {
    const perRow = Math.max(1, columns);
    return Array.from({length: count}, (_, index) => ({
      x: index % perRow,
      y: Math.floor(index / perRow),
      width: 1,
      height: 1,
    }));
  }
  const bigCount = count % 2 === 0 ? 2 : 1;
  const pairedCount = Math.max(0, count - bigCount);
  return Array.from({length: count}, (_, index) =>
    index < pairedCount
      ? {x: index % 2, y: Math.floor(index / 2), width: 1, height: 1}
      : {x: 0, y: pairedCount / 2 + (index - pairedCount) * 2, width: 2, height: 2},
  );
}

// 指の位置(単位)に一番近い置き場所。中にあれば距離0。
function slotAt(slots: ReorderSlot[], x: number, y: number): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  slots.forEach((slot, index) => {
    const dx = Math.max(slot.x - x, 0, x - (slot.x + slot.width));
    const dy = Math.max(slot.y - y, 0, y - (slot.y + slot.height));
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

// 視聴タブのセルの並び替えドラッグ(つまみを掴んで上下左右へ動かす)。
// 移動先は「掴んだ時のセルの中心 + 掴んでからの指の移動量(dx/dy)」が入る置き場所で決める。
// 2列の表示では末尾のセルが全幅・2倍の高さなので、行を一律に「列の数ずつ」と数えると、
// 右上のセルを1段下げただけで一番下へ飛び、一番下のセルを1段上げると右上へ飛んでいた。
//
// PanResponder は dx/dy を自分の gestureState に積み上げるので、ドラッグ中に作り直すと
// dx/dy が 0 から数え直しになる。以前は index(並べ替えるたびに変わる)などに応じて
// 作り直していたため、1つ入れ替えた後は指の移動量が足りなくなり、2行以上動かすと
// セルが指に付いて来ず、離した時に目標より手前に落ちていた。
// PanResponder は1度だけ作り、変わる値は ref から読む。
export function useReorderDrag(options: ReorderDragOptions) {
  const [reordering, setReordering] = useState(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const dragOriginRef = useRef(options.index);
  const dragCurrentRef = useRef(options.index);
  // 1単位(半分の幅のセル)の大きさ。掴んだ時のセルの大きさから出す(ドラッグ中にセルが
  // 全幅の置き場所へ移ると、そのセルの大きさが変わるため)。
  const unitRef = useRef({width: 80, height: 80});

  const responder = useMemo(() => {
    const updateDragTarget = (dx: number, dy: number) => {
      const {count, columns, onMove, onInteract} = optionsRef.current;
      onInteract();
      if (count <= 0) {
        return;
      }
      const slots = reorderSlots(count, columns);
      const origin = slots[Math.max(0, Math.min(count - 1, dragOriginRef.current))];
      const unit = unitRef.current;
      const target = slotAt(
        slots,
        origin.x + origin.width / 2 + dx / unit.width,
        origin.y + origin.height / 2 + dy / unit.height,
      );
      if (target !== dragCurrentRef.current) {
        // 即時スワップだと入れ替わりが視認できない。state 変更前に LayoutAnimation を
        // 仕込み、周囲のセルがスライドして場所を空ける動きにする。
        LayoutAnimation.configureNext(
          LayoutAnimation.create(200, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity),
        );
        onMove(dragCurrentRef.current, target);
        dragCurrentRef.current = target;
      }
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        const {index, count, columns, cellLayout, onInteract} = optionsRef.current;
        onInteract();
        dragOriginRef.current = index;
        dragCurrentRef.current = index;
        const origin = reorderSlots(count, columns)[index] ?? {x: 0, y: 0, width: 1, height: 1};
        unitRef.current = {
          width: Math.max(80, cellLayout.width || 0) / origin.width,
          height: Math.max(80, cellLayout.height || 0) / origin.height,
        };
        setReordering(true);
      },
      onPanResponderMove: (_, gesture) => updateDragTarget(gesture.dx, gesture.dy),
      onPanResponderRelease: (_, gesture) => {
        updateDragTarget(gesture.dx, gesture.dy);
        setReordering(false);
      },
      onPanResponderTerminate: () => {
        setReordering(false);
      },
    });
  }, []);
  return {panHandlers: responder.panHandlers, reordering};
}
