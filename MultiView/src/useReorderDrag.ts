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

// 視聴タブのセルの並び替えドラッグ(つまみを掴んで上下左右へ動かす)。
// 移動先は「掴んだ時の位置 + 掴んでからの指の移動量(dx/dy) ÷ セルの大きさ」で決める。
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

  const responder = useMemo(() => {
    const updateDragTarget = (dx: number, dy: number) => {
      const {count, columns, cellLayout, onMove, onInteract} = optionsRef.current;
      onInteract();
      const rowHeight = Math.max(80, cellLayout.height || 0);
      const colWidth = Math.max(80, cellLayout.width || 0);
      const rowDelta = Math.round(dy / rowHeight);
      const colDelta = columns > 1 ? Math.round(dx / colWidth) : 0;
      const target = Math.max(0, Math.min(count - 1, dragOriginRef.current + rowDelta * columns + colDelta));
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
        optionsRef.current.onInteract();
        dragOriginRef.current = optionsRef.current.index;
        dragCurrentRef.current = optionsRef.current.index;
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
