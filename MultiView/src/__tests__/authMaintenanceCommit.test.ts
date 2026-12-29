import {
  defaultAuthState,
  mergeAuthUpdateSnapshot,
  runAuthMaintenance,
  sanitizeAuthState,
  type AuthState,
} from '../auth';

// このファイルは auth.ts の「Twitch の確認は 1 時間に 1 回」の状態を他のテストと共有しないよう、
// 単独のファイルにしている(最初の呼び出しで必ず確認が走る)。

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function response(json: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: jest.fn().mockResolvedValue(json),
    text: jest.fn().mockResolvedValue(JSON.stringify(json)),
  } as unknown as Response;
}

describe('auth maintenance commit', () => {
  it('keeps the refreshed Twitch tokens when the validate in the same pass also updated the session', async () => {
    // 確認(validate)では有効だが残りが 5 分を切っている → 同じ回で確認の結果を保存し、続けて更新(refresh)する。
    const fetchMock = jest.fn(async (url: string) => {
      if (url.includes('/oauth2/validate')) {
        return response({user_id: 'user-1', expires_in: 200});
      }
      return response({access_token: 'twitch-access-2', refresh_token: 'twitch-refresh-2', expires_in: 14400});
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // App.tsx の updateAuth と同じ: 渡された値を最新の状態へ重ねて、保存してから公開する。
    let state: AuthState = sanitizeAuthState({
      ...defaultAuthState,
      twitch: {
        config: {...defaultAuthState.twitch.config, clientId: 'twitch-client'},
        token: {
          accessToken: 'twitch-access-1',
          refreshToken: 'twitch-refresh-1',
          expiresAt: Date.now() + 200_000,
          userID: 'user-1',
        },
      },
    });
    const commit = jest.fn(async (merged: AuthState, base: AuthState) => {
      state = mergeAuthUpdateSnapshot(sanitizeAuthState(base), state, sanitizeAuthState(merged));
      return state;
    });

    await runAuthMaintenance(() => state, commit);

    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      'https://id.twitch.tv/oauth2/validate',
      'https://id.twitch.tv/oauth2/token',
    ]);
    // 古い refresh token は更新に使い終えている。新しい組を保存していないと、次の更新も古い組で行うことになる。
    expect(state.twitch.token).toMatchObject({
      accessToken: 'twitch-access-2',
      refreshToken: 'twitch-refresh-2',
      userID: 'user-1',
    });
    expect(state.twitch.token?.expiresAt).toBeGreaterThan(Date.now() + 3600_000);
  });

  it('still keeps a login that finished while the maintenance pass was running', async () => {
    let state: AuthState = sanitizeAuthState({
      ...defaultAuthState,
      kick: {
        config: {...defaultAuthState.kick.config, clientId: 'kick-client'},
        token: {accessToken: 'kick-old', refreshToken: 'kick-refresh-old', expiresAt: Date.now() - 1},
      },
    });
    const fetchMock = jest.fn(async () => {
      // 更新の応答が届く前に、利用者がログインし直した。
      state = sanitizeAuthState({
        ...state,
        kick: {
          ...state.kick,
          token: {accessToken: 'kick-new-login', refreshToken: 'kick-new-refresh', expiresAt: Date.now() + 3600_000},
        },
      });
      return response({access_token: 'kick-stale-refresh', refresh_token: 'kick-stale-rotated', expires_in: 3600});
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const commit = jest.fn(async (merged: AuthState, base: AuthState) => {
      state = mergeAuthUpdateSnapshot(sanitizeAuthState(base), state, sanitizeAuthState(merged));
      return state;
    });

    await runAuthMaintenance(() => state, commit);

    expect(state.kick.token?.accessToken).toBe('kick-new-login');
    expect(state.kick.token?.refreshToken).toBe('kick-new-refresh');
  });
});
