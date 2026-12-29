import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {View} from 'react-native';
import {useReorderDrag} from '../useReorderDrag';

type Props = {index: number; count: number; columns: number; onMove: (index: number, target: number) => void};
const cellLayout = {width: 300, height: 100};
const onInteract = () => undefined;

function Cell({index, count, columns, onMove}: Props) {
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
});
