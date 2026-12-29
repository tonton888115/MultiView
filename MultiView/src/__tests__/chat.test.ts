import {
  extractYouTubeChatSessionFromHTML,
  kickHeartbeatResponse,
  kickSupportEvent,
  markYouTubeOfficialChatActive,
  youtubeChatEventsFromAction,
  youtubeChatPollDelayMs,
  youtubeOfficialChatActive,
} from '../chat';

describe('Kick support events', () => {
  it('answers the Pusher heartbeat so an idle chat socket is not disconnected', () => {
    expect(kickHeartbeatResponse('{"event":"pusher:ping","data":{}}'))
      .toBe('{"event":"pusher:pong","data":{}}');
    expect(kickHeartbeatResponse('{"event":"App\\\\Events\\\\ChatMessageEvent"}')).toBeNull();
  });

  it('converts official subscription and gift payloads into structured gift events', () => {
    expect(kickSupportEvent('App\\Events\\GiftedSubscriptionsEvent', {
      id: 'gift-event-1',
      gifter: {username: 'alice'},
      gifted_quantity: 5,
    })).toMatchObject({
      id: 'gift-event-1',
      platform: 'kick',
      author: 'alice',
      superInfo: 'Kick gift subscription',
    });
    expect(kickSupportEvent('ChannelSubscriptionEvent', {
      id: 'sub-event-1',
      user: {username: 'bob'},
    })).toMatchObject({
      id: 'sub-event-1',
      author: 'bob',
      superInfo: 'Kick subscription',
    });
    expect(kickSupportEvent('ChatMessageEvent', {username: 'alice'})).toBeNull();
  });
});

describe('extractYouTubeChatSessionFromHTML', () => {
  it('falls back to the live_chat HTML when the watch page has no continuation', () => {
    const session = extractYouTubeChatSessionFromHTML([
      '<script>ytcfg.set({"INNERTUBE_API_KEY":"watch-key","INNERTUBE_CONTEXT":{"client":{"clientName":"WEB","clientVersion":"watch-version"}}});</script>',
      '<script>var ytInitialData = {"contents":{"liveChatRenderer":{"continuations":[{"invalidationContinuationData":{"continuation":"live-cont","timeoutMs":1500}}]}}};</script>',
    ]);

    expect(session.apiKey).toBe('watch-key');
    expect(session.continuation).toBe('live-cont');
    expect(session.context.client.clientVersion).toBe('watch-version');
  });

  it('prefers YouTube live chat all-messages continuation over top chat', () => {
    const session = extractYouTubeChatSessionFromHTML([
      '<script>ytcfg.set({"INNERTUBE_API_KEY":"chat-key","INNERTUBE_CONTEXT_CLIENT_NAME":1,"VISITOR_DATA":"visitor-1","INNERTUBE_CONTEXT":{"client":{"clientName":"WEB","clientVersion":"chat-version"}}});</script><script>window["ytInitialData"] = {"contents":{"liveChatRenderer":{"continuations":[{"reloadContinuationData":{"continuation":"top-renderer-cont"}}]},"sortFilterSubMenuRenderer":{"subMenuItems":[{"title":"トップチャット","selected":true,"continuation":{"reloadContinuationData":{"continuation":"top-cont"}}},{"title":"チャット","subtitle":"すべてのメッセージが表示されます","selected":false,"continuation":{"reloadContinuationData":{"continuation":"all-cont"}}}]}}};</script>',
    ]);

    expect(session.continuation).toBe('all-cont');
    expect(session.headerClientName).toBe('1');
    expect(session.visitorData).toBe('visitor-1');
    expect(session.context.client.visitorData).toBe('visitor-1');
  });
});

describe('youtubeChatEventsFromAction', () => {
  it('keeps every nested YouTube chat item and preserves emoji/sticker tokens', () => {
    const events = youtubeChatEventsFromAction({
      addChatItemAction: {
        item: {
          liveChatTextMessageRenderer: {
            id: 'plain-1',
            authorName: {simpleText: 'alice'},
            message: {runs: [{text: 'hello '}, {emoji: {shortcuts: [':yt:'], image: {thumbnails: [{url: '//example.test/yt.png', width: 48}]}}}]},
          },
        },
      },
      replayChatItemAction: {
        actions: [
          {
            addChatItemAction: {
              item: {
                liveChatTextMessageRenderer: {
                  id: 'plain-2',
                  authorName: {simpleText: 'bob'},
                  message: {runs: [{text: 'second comment'}]},
                },
              },
            },
          },
          {
            addChatItemAction: {
              item: {
                liveChatPaidStickerRenderer: {
                  id: 'sticker-1',
                  authorName: {simpleText: 'carol'},
                  purchaseAmountText: {simpleText: '$2.00'},
                  sticker: {
                    accessibility: {accessibilityData: {label: 'party sticker'}},
                    thumbnails: [{url: 'https://example.test/sticker.webp', width: 96}],
                  },
                },
              },
            },
          },
        ],
      },
    });

    expect(events.map(event => event.id)).toEqual(['plain-1', 'plain-2', 'sticker-1']);
    expect(events[0].tokens).toEqual([
      {kind: 'text', text: 'hello '},
      {kind: 'image', url: 'https://example.test/yt.png', alt: ':yt:'},
    ]);
    expect(events[2].text).toBe('party sticker');
    expect(events[2].superInfo).toBe('$2.00');
    expect(events[2].tokens).toEqual([{kind: 'image', url: 'https://example.test/sticker.webp', alt: 'party sticker'}]);
  });

  it('deduplicates recursive renderer hits by YouTube message id', () => {
    const renderer = {
      id: 'same-id',
      authorName: {simpleText: 'alice'},
      message: {runs: [{text: 'only once'}]},
    };
    const events = youtubeChatEventsFromAction({
      addChatItemAction: {item: {liveChatTextMessageRenderer: renderer}},
      nestedDuplicate: {liveChatTextMessageRenderer: renderer},
    });

    expect(events).toHaveLength(1);
    expect(events[0].text).toBe('only once');
  });

  it('drops YouTube system guidance renderers from danmaku', () => {
    const events = youtubeChatEventsFromAction({
      guide: {
        liveChatViewerEngagementMessageRenderer: {
          id: 'rules',
          message: {runs: [{text: 'ルールを守ってチャットしてください'}]},
        },
      },
      mode: {
        liveChatModeChangeMessageRenderer: {
          id: 'mode',
          text: {runs: [{text: 'チャンネル登録者限定モードです'}]},
        },
      },
      autoMod: {
        liveChatAutoModMessageRenderer: {
          id: 'auto-mod',
          message: {runs: [{text: 'このメッセージは保留中です'}]},
        },
      },
      realComment: {
        liveChatTextMessageRenderer: {
          id: 'real',
          authorName: {simpleText: 'alice'},
          message: {runs: [{text: 'real chat'}]},
        },
      },
    });

    expect(events.map(event => event.id)).toEqual(['real']);
  });

  it('keeps image-only YouTube custom emoji and membership gift renderers', () => {
    const events = youtubeChatEventsFromAction({
      addChatItemAction: {
        item: {
          liveChatTextMessageRenderer: {
            id: 'emoji-only',
            authorName: {simpleText: 'dave'},
            message: {
              runs: [
                {
                  emoji: {
                    shortcuts: [':wave:'],
                    image: {thumbnails: [{url: 'https://example.test/wave.webp', width: 64}]},
                  },
                },
              ],
            },
          },
        },
      },
      gift: {
        liveChatSponsorshipsGiftRedemptionAnnouncementRenderer: {
          id: 'gift-1',
          authorName: {simpleText: 'erin'},
          headerPrimaryText: {runs: [{text: 'gift membership received'}]},
          headerSubtext: {
            runs: [
              {text: 'thanks '},
              {
                emoji: {
                  shortcuts: [':spark:'],
                  image: {thumbnails: [{url: '//example.test/spark.gif', width: 48}]},
                },
              },
            ],
          },
        },
      },
    });

    expect(events.map(event => event.id)).toEqual(['emoji-only', 'gift-1']);
    expect(events[0].text).toBe(':wave:');
    expect(events[0].tokens).toEqual([{kind: 'image', url: 'https://example.test/wave.webp', alt: ':wave:'}]);
    expect(events[1].text).toContain('gift membership received');
    expect(events[1].tokens).toContainEqual({kind: 'image', url: 'https://example.test/spark.gif', alt: ':spark:'});
  });

  it('shows membership gift purchases, whose sender and text live in the sponsorships header', () => {
    // get_live_chat の addChatItemAction の形(送った人・文は header.liveChatSponsorshipsHeaderRenderer の中)。
    const events = youtubeChatEventsFromAction({
      addChatItemAction: {
        item: {
          liveChatSponsorshipsGiftPurchaseAnnouncementRenderer: {
            id: 'gift-purchase-1',
            timestampUsec: '1700000000000000',
            authorExternalChannelId: 'UCgifter',
            header: {
              liveChatSponsorshipsHeaderRenderer: {
                authorName: {simpleText: 'grace'},
                primaryText: {runs: [{text: 'Gifted ', bold: true}, {text: '5', bold: true}, {text: ' memberships', bold: true}]},
                image: {thumbnails: [{url: 'https://example.test/gift.png', width: 64}]},
              },
            },
          },
        },
      },
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      id: 'gift-purchase-1',
      author: 'grace',
      text: 'Gifted 5 memberships',
      superInfo: 'Gifted 5 memberships',
      highlighted: true,
    });
  });

  it('keeps image-only YouTube custom emoji even when YouTube omits shortcuts', () => {
    const events = youtubeChatEventsFromAction({
      addChatItemAction: {
        item: {
          liveChatTextMessageRenderer: {
            id: 'emoji-no-shortcut',
            authorName: {simpleText: 'frank'},
            message: {
              runs: [
                {
                  emoji: {
                    image: {thumbnails: [{url: 'https://example.test/original-stamp.webp', width: 96}]},
                  },
                },
              ],
            },
          },
        },
      },
    });

    expect(events).toHaveLength(1);
    expect(events[0].text).toBe('emoji');
    expect(events[0].tokens).toEqual([{kind: 'image', url: 'https://example.test/original-stamp.webp', alt: 'emoji'}]);
  });
});

describe('youtubeChatPollDelayMs', () => {
  it('polls YouTube live chat more frequently than the default continuation timeout while staying bounded', () => {
    expect(youtubeChatPollDelayMs(3000)).toBe(1600);
    expect(youtubeChatPollDelayMs(500)).toBe(700);
    expect(youtubeChatPollDelayMs(undefined)).toBe(1600);
  });
});

describe('YouTube InnerTube polling while the official chat bridge delivers', () => {
  it('reports the official bridge as active only until its window ends', () => {
    markYouTubeOfficialChatActive('youtube:test', 10_000);
    expect(youtubeOfficialChatActive('youtube:test', 9_999)).toBe(true);
    expect(youtubeOfficialChatActive('youtube:test', 10_000)).toBe(false);
    expect(youtubeOfficialChatActive('youtube:other', 0)).toBe(false);
  });
});
