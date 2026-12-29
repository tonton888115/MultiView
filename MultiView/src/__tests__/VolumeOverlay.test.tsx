import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {Text, View} from 'react-native';
import {VolumeOverlay} from '../components/VolumeOverlay';
import type {StreamItem} from '../types';

const stream: StreamItem = {id: 'twitch:test', platform: 'twitch', channel: 'test'};

function renderOverlay(onVolume: jest.Mock) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<VolumeOverlay stream={stream} volume={0.5} color="#fff" onVolume={onVolume} />);
  });
  // 一番外側の View がドラッグを受ける(PanResponder の handlers と onLayout を持つ)。
  const overlay = renderer.root.findAll(node => node.type === View && typeof node.props.onResponderGrant === 'function')[0];
  act(() => {
    overlay.props.onLayout({nativeEvent: {layout: {x: 0, y: 0, width: 42, height: 200}}});
  });
  return {renderer, overlay};
}

describe('VolumeOverlay', () => {
  it('keeps the touch target on the overlay itself, so locationY is measured from the overlay, not from the thumb or track', () => {
    // React Native の locationY は「触れた要素」から測る。つまみ(15px)や細い線、♪ の上で触れると、
    // その子要素の上端からの値になり、音量が跳ぶ(つまみを掴むと 100% 近くになる)。
    const {overlay} = renderOverlay(jest.fn());
    const touchableChildren = overlay
      .findAll(node => (node.type === View || node.type === Text) && node !== overlay)
      .filter(node => {
        // 祖先(overlay を除く)か自分が pointerEvents="none" なら触れる対象にならない。
        let current: TestRenderer.ReactTestInstance | null = node;
        while (current && current !== overlay) {
          if (current.props.pointerEvents === 'none') {
            return false;
          }
          current = current.parent;
        }
        return true;
      });
    expect(touchableChildren).toHaveLength(0);
  });

  it('maps a drag on the overlay to a volume and commits it on release', () => {
    const onVolume = jest.fn();
    const {overlay} = renderOverlay(onVolume);
    const touch = (locationY: number) => ({
      nativeEvent: {locationY, locationX: 20, pageX: 20, pageY: locationY, changedTouches: [], touches: [], identifier: 1, target: 1, timestamp: Date.now()},
      touchHistory: {
        touchBank: [{
          touchActive: true,
          startPageX: 20,
          startPageY: locationY,
          startTimeStamp: 0,
          currentPageX: 20,
          currentPageY: locationY,
          currentTimeStamp: 0,
          previousPageX: 20,
          previousPageY: locationY,
          previousTimeStamp: 0,
        }],
        numberActiveTouches: 1,
        indexOfSingleActiveTouch: 0,
        mostRecentTimeStamp: 0,
      },
    });
    act(() => {
      overlay.props.onResponderGrant(touch(50));
    });
    expect(onVolume).toHaveBeenLastCalledWith(stream, 0.75);
    act(() => {
      overlay.props.onResponderRelease(touch(50));
    });
    expect(onVolume).toHaveBeenLastCalledWith(stream, 0.75);
  });
});
