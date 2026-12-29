import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {Text} from 'react-native';
import {ViewerCountBadge} from '../components/ViewerCountBadge';
import {makeStream} from '../playback';
import {fetchViewerCount, viewerCountOffline} from '../viewerCount';
import type {StreamItem} from '../types';

// 配信が終わってオフラインになったら、前の視聴者数のバッジを出し続けない。
// 取得の失敗(回線断・応答が読めない)では、これまでどおり最後の数を残す。
describe('viewer count after the stream goes offline', () => {
  const originalFetch = globalThis.fetch;
  let body: unknown;
  let failing: boolean;

  beforeEach(() => {
    jest.useFakeTimers();
    failing = false;
    globalThis.fetch = jest.fn(async () => {
      if (failing) {
        throw new Error('network down');
      }
      return {ok: true, url: '', json: async () => body, text: async () => JSON.stringify(body)} as unknown as Response;
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.useRealTimers();
  });

  const badgeText = (renderer: TestRenderer.ReactTestRenderer) =>
    renderer.root
      .findAll(node => node.type === Text)
      .map(node => (Array.isArray(node.props.children) ? node.props.children.join('') : String(node.props.children)))
      .find(text => text.endsWith('人')) ?? null;

  async function renderBadge(stream: StreamItem) {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<ViewerCountBadge stream={stream} visible />);
    });
    return renderer;
  }

  async function nextPoll() {
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });
  }

  it('hides the Kick badge once the channel reports no livestream', async () => {
    body = {livestream: {viewer_count: 120}};
    const renderer = await renderBadge(makeStream('kick', 'someone'));
    expect(badgeText(renderer)).toBe('120人');

    body = {livestream: null};
    await nextPoll();
    expect(badgeText(renderer)).toBeNull();
    await act(async () => renderer.unmount());
  });

  it('hides the Twitch badge once the user has no stream', async () => {
    body = {data: {user: {stream: {viewersCount: 55}}}};
    const renderer = await renderBadge(makeStream('twitch', 'someone'));
    expect(badgeText(renderer)).toBe('55人');

    body = {data: {user: {stream: null}}};
    await nextPoll();
    expect(badgeText(renderer)).toBeNull();
    await act(async () => renderer.unmount());
  });

  it('keeps the last count when the request fails or the answer cannot be read', async () => {
    body = {livestream: {viewer_count: 120}};
    const renderer = await renderBadge(makeStream('kick', 'someone'));
    expect(badgeText(renderer)).toBe('120人');

    failing = true;
    await nextPoll();
    expect(badgeText(renderer)).toBe('120人');

    failing = false;
    body = {message: 'rate limited'};
    await nextPoll();
    expect(badgeText(renderer)).toBe('120人');
    await act(async () => renderer.unmount());
  });

  it('tells offline apart from an unreadable answer', async () => {
    body = {livestream: null};
    await expect(fetchViewerCount(makeStream('kick', 'someone'))).resolves.toBe(viewerCountOffline);
    body = {message: 'not found'};
    await expect(fetchViewerCount(makeStream('kick', 'someone'))).resolves.toBeNull();
    body = {data: {user: {stream: null}}};
    await expect(fetchViewerCount(makeStream('twitch', 'someone'))).resolves.toBe(viewerCountOffline);
    body = {data: {user: null}};
    await expect(fetchViewerCount(makeStream('twitch', 'someone'))).resolves.toBeNull();
    body = {errors: [{message: 'service timeout'}]};
    await expect(fetchViewerCount(makeStream('twitch', 'someone'))).resolves.toBeNull();
  });
});
