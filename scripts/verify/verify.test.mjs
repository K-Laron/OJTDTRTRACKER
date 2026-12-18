import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthToken } from '../../server/services/auth-token.js';
import { redactDiagnostic } from './drive.mjs';
import { readPorts, stackUrls } from './config.mjs';
import { validateScratchUri, validateState } from './stack.mjs';

test('verification requires distinct ports outside the launcher and development defaults', () => {
  for (const port of [5000, 5173, 27017, 27018, 5180, -1, 65536, 'bad', '0']) {
    assert.throws(() => readPorts({ VERIFY_BACKEND_PORT: String(port) }), /ports/);
  }
  assert.equal(readPorts({ VERIFY_BACKEND_PORT: '5011' }).backend, 5011);
});

test('the selected Mongo database must be disposable even with a misleading query or host', () => {
  validateScratchUri('mongodb://localhost:27019/ojt_verify_test?directConnection=true');
  for (const uri of ['mongodb://localhost/tracker?appName=/ojt_verify_test',
    'mongodb://ojt_verify_test/tracker', 'mongodb://localhost/ojt_verify_test-real',
    'mongodb://localhost/']) {
    assert.throws(() => validateScratchUri(uri));
  }
});

test('reject unsafe stack state before sending credentials or stopping resources', () => {
  const ports = readPorts({});
  const urls = stackUrls(ports);
  const state = { runId: 'abc', containerName: 'ojt-verify-abc', ports, urls, processes: [{ pid: 22 }, { pid: 23 }] };
  validateState(state);
  for (const override of [
    { containerName: 'other' }, { processes: [{ pid: -1 }, { pid: 2 }] },
    { urls: { ...urls, backend: 'http://127.0.0.1:5000' } },
  ]) assert.throws(() => validateState({ ...state, ...override }));
});

test('diagnostics omit session tokens and scratch passwords', () => {
  const token = createAuthToken();
  const message = redactDiagnostic(`failed ?token=short&x=1 password123 Bearer ${token}`, ['password123']);
  assert.equal(message, 'failed ?token=[redacted]&x=1 [redacted] Bearer [redacted]');
});
