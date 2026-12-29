import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {View} from 'react-native';
import {useReorderDrag} from '../useReorderDrag';

type Props = {
  index: number;
  count: number;
  columns: number;
  onMove: (index: number, target: number) => void;
  cellLayout?: {width: number; height: number};
};
const halfCellLayout = {width: 300, height: 100};
const onInteract = () => undefined;

function Cell({index, count, columns, onMove, cellLayout = halfCellLayout}: Props) {
  const {panHandlers, reordering} = useReorderDrag({index, count, columns, cellLayout, onMove, onInteract});
  return <View testID={reordering ? 'dragging' : 'idle'} {...panHandlers} />;
}

// PanResponder は touchHistory の前回と今回の位置の差から dx/dy を積み上げる。
function touchEvent(pageY: number, previousPageY: number, pageX = 0, previousPageX = 0) {
  return {
    nativeEvent: {pageX, pageY, locationX: 0, locationY: 0, changedTouches: [], touches: [], identifier: 1, target: 1, timestamp: 0},
    touchHistory: {
      touchBank: [{
        touchActive: true,
        startPageX: 0,
        startPageY: 0,
        startTimeStamp: 0,
        currentPageX: pageX,
        currentPageY: pageY,
        currentTimeStamp: pageY + 1,
        previousPageX,
        previousPageY,
        previousTimeStamp: previousPageY,
      }],
      numberActiveTouches: 1,
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: pageY + 1,
    },
  };
}

describe('useReorderDrag', () => {
  it('keeps following one drag across several rows even though the cell index changes while dragging', () => {
    const moves: Array<[number, number]> = [];
    let index = 0;
    const onMove = (from: number, to: number) => {
      moves.push([from, to]);
      index = to;
    };
    let renderer!: TestRenderer.ReactTestRenderer;
    const render = () => <Cell index={index} count={4} columns={1} onMove={onMove} />;
    act(() => {
      renderer = TestRenderer.create(render());
    });
    const handle = () => renderer.root.findByType(View);
    act(() => {
      handle().props.onResponderGrant(touchEvent(0, 0));
    });
    // 指を下へ 1 行と少し(120px)。0 → 1 へ入れ替わる。
    act(() => {
      handle().props.onResponderMove(touchEvent(120, 0));
    });
    // 親が並べ替えたので、このセルは index 1 で描き直される(ViewingScreen と同じ)。
    act(() => {
      renderer.update(render());
    });
    // 同じ指のまま、さらに下へ(合計 220px = 2 行と少し)。1 → 2 へ進むはずで、元の位置(0)へ戻ってはいけない。
    act(() => {
      handle().props.onResponderMove(touchEvent(220, 120));
    });
    act(() => {
      renderer.update(render());
    });
    act(() => {
      handle().props.onResponderRelease(touchEvent(220, 220));
    });
    expect(moves).toEqual([[0, 1], [1, 2]]);
    expect(index).toBe(2);
  });

  it('moves by columns in the grid', () => {
    const moves: Array<[number, number]> = [];
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(<Cell index={0} count={4} columns={2} onMove={(from, to) => moves.push([from, to])} />);
    });
    const handle = renderer.root.findByType(View);
    act(() => {
      handle.props.onResponderGrant(touchEvent(0, 0));
    });
    act(() => {
      handle.props.onResponderMove(touchEvent(10, 0, 310, 0));
    });
    expect(moves).toEqual([[0, 1]]);
  });

  // 2列の表示で4本のとき: 0・1 が上の段に並び、2・3 は全幅(縦も2倍)で下へ縦に積まれる。
  //   [0][1]
  //   [  2  ]
  //   [  3  ]
  function dragOnce(index: number, cellLayout: {width: number; height: number}, dy: number, dx = 0) {
    const moves: Array<[number, number]> = [];
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <Cell index={index} count={4} columns={2} cellLayout={cellLayout} onMove={(from, to) => moves.push([from, to])} />,
      );
    });
    const handle = renderer.root.findByType(View);
    act(() => {
      handle.props.onResponderGrant(touchEvent(1000, 1000, 1000, 1000));
    });
    act(() => {
      handle.props.onResponderMove(touchEvent(1000 + dy, 1000, 1000 + dx, 1000));
    });
    act(() => {
      handle.props.onResponderRelease(touchEvent(1000 + dy, 1000 + dy, 1000 + dx, 1000 + dx));
    });
    return moves;
  }

  it('drops the top-right grid cell into the full-width row right below it, not at the bottom', () => {
    expect(dragOnce(1, halfCellLayout, 110)).toEqual([[1, 2]]);
  });

  it('lifts the bottom full-width grid cell one row up to the row right above it, not to the top-right', () => {
    expect(dragOnce(3, {width: 600, height: 200}, -210)).toEqual([[3, 2]]);
  });

  it('does not reorder full-width grid cells by moving sideways', () => {
    expect(dragOnce(2, {width: 600, height: 200}, 0, 320)).toEqual([]);
  });
});
