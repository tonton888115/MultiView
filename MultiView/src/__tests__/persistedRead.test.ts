import {readPersistedItem} from '../persistedRead';

function storage(values: Record<string, string | Error | null>) {
  return {
    getItem: jest.fn(async (key: string) => {
      const value = values[key] ?? null;
      if (value instanceof Error) {
        throw value;
      }
      return value;
    }),
  };
}

describe('readPersistedItem', () => {
  it('reports a failed read instead of treating it as empty, so startup does not overwrite the saved list', async () => {
    const backend = storage({streams: new Error('SQLITE_BUSY')});
    await expect(readPersistedItem(backend, 'streams')).resolves.toEqual({ok: false});
  });

  it('does not fall back to the legacy list when the current key could not be read', async () => {
    const backend = storage({streams: new Error('SQLITE_BUSY'), legacyStreams: '[{"platform":"kick","channel":"old"}]'});
    await expect(readPersistedItem(backend, 'streams', 'legacyStreams')).resolves.toEqual({ok: false});
  });

  it('reads the current key, then the legacy key when the current one is missing', async () => {
    await expect(readPersistedItem(storage({streams: '[]', legacyStreams: '[1]'}), 'streams', 'legacyStreams')).resolves.toEqual({ok: true, value: '[]'});
    await expect(readPersistedItem(storage({legacyStreams: '[1]'}), 'streams', 'legacyStreams')).resolves.toEqual({ok: true, value: '[1]'});
    await expect(readPersistedItem(storage({}), 'streams', 'legacyStreams')).resolves.toEqual({ok: true, value: null});
  });

  it('reports failure when the current key is missing and the legacy read fails', async () => {
    await expect(readPersistedItem(storage({legacyStreams: new Error('disk')}), 'streams', 'legacyStreams')).resolves.toEqual({ok: false});
  });
});
