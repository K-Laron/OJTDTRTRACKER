import { bumpResourceVersions } from './resource-version.js';

let clients = [];

export function addSyncClient(userId, res) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  // Send initial connected event
  res.write('data: {"type":"connected"}\n\n');

  const client = { userId, res };
  clients.push(client);

  return () => {
    clients = clients.filter((c) => c !== client);
  };
}

// `changes` carries the mutated documents ({entries, deletedEntries,
// holidays, deletedHolidays, config}) so other tabs can apply the delta
// locally instead of refetching whole resources. Null changes keep the
// legacy refetch behavior (import, background holiday sync).
export function notifyClients(userId, resources = ['entries', 'holidays', 'config'], changes = null) {
  bumpResourceVersions(userId, resources);
  const payload = JSON.stringify({ type: 'update', resources, ...(changes ? { changes } : {}) });
  clients
    .filter((c) => c.userId === userId)
    .forEach((client) => client.res.write(`data: ${payload}\n\n`));
}
