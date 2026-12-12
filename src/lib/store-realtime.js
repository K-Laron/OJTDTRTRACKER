const API_BASE = '/api';
const DEFAULT_RESOURCES = ['entries', 'holidays', 'config'];

// Coalesces refresh requests: while one is in flight, later requests only
// queue their resources, and the queued set runs once the flight settles.
export function scheduleServerRefresh(store, resources = DEFAULT_RESOURCES) {
  if (!store.userId || !store.authToken) return;
  const nextResources = new Set(resources);
  if (store.syncInFlight) {
    for (const resource of nextResources) store.syncQueued.add(resource);
    return store.syncInFlight;
  }

  store.syncQueued = new Set();
  store.syncInFlight = store._refreshResources(nextResources)
    .catch(err => {
      console.error('Real-time sync error:', err);
    })
    .finally(() => {
      store.syncInFlight = null;
      if (store.syncQueued.size) {
        const queuedResources = [...store.syncQueued];
        store.syncQueued.clear();
        scheduleServerRefresh(store, queuedResources);
      }
    });

  return store.syncInFlight;
}

export function handleSyncMessage(store, data) {
  if (data?.type !== 'update') return;
  if (store._consumeLocalSyncSkip()) return;
  const resources = Array.isArray(data.resources) && data.resources.length
    ? data.resources
    : DEFAULT_RESOURCES;
  // Delta payloads apply locally with zero requests. During hydration
  // init may discard state, so fall back to a full refresh there.
  if (data.changes && !store.isHydrating) {
    store._applyDelta(data.changes);
    return;
  }
  scheduleServerRefresh(store, resources);
}

// fetch-based SSE reader. EventSource cannot send auth headers, which
// forced the token into the URL. Reconnects with a short pause until
// stopPolling aborts, a 401 arrives, or the signed-in user changes.
export function startPolling(store) {
  if (!store.userId || !store.authToken || store._syncAbort) return;
  const controller = new AbortController();
  store._syncAbort = controller;
  const { signal } = controller;

  const run = async () => {
    while (!signal.aborted) {
      try {
        const res = await fetch(`${API_BASE}/sync`, {
          headers: store.getAuthHeaders(),
          signal,
        });
        if (res.status === 401) break;
        if (!res.ok || !res.body) throw new Error(`Sync stream failed (${res.status})`);

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary = buffer.indexOf('\n\n');
          while (boundary !== -1) {
            const block = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const dataLines = block
              .split('\n')
              .filter(line => line.startsWith('data:'))
              .map(line => line.slice(5).trim());
            if (dataLines.length) {
              try {
                handleSyncMessage(store, JSON.parse(dataLines.join('\n')));
              } catch {
                // Ignore a malformed event instead of dropping the stream.
              }
            }
            boundary = buffer.indexOf('\n\n');
          }
        }
      } catch (err) {
        if (signal.aborted) break;
        console.error('Real-time sync error, reconnecting:', err);
      }
      if (!signal.aborted) {
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }
    if (store._syncAbort === controller) store._syncAbort = null;
  };
  void run();
}

export function stopPolling(store) {
  store._syncAbort?.abort();
  store._syncAbort = null;
}
