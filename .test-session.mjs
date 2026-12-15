// Test helper for the DSH 0.3 session API: validated log -> ArraySessionData -> Session.fromData.
import { checkSessionLog, buildSessionHeader, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session';
import { ArraySessionData } from '@deepseek-ai/dsh-session-data';
import { Session } from '@deepseek-ai/dsh-session-store';

export { SESSION_FORMAT_VERSION };

// Minimal SessionDataService face for tests: Session.requestHeader() reads the
// latest request/header state through the data object's bound service.
const dataService = {
  getState(data, key) {
    const meta = { seq: data.seq, stateVersion: undefined, registered: false, error: false };
    if (key === 'requestHeader') {
      const header = data.snapshotEvents().findLast((event) => event.type === 'request/header')?.data.header;
      return header === undefined ? undefined : { value: header, meta };
    }
    if (key === 'requestContext') {
      const context = data.snapshotEvents().findLast((event) => event.type === 'request/context')?.data;
      return context === undefined ? undefined : { value: context, meta };
    }
    return undefined;
  },
  getStates(data, keys) {
    const out = {};
    for (const key of keys ?? ['requestHeader', 'requestContext']) {
      const entry = this.getState(data, key);
      if (entry) out[key] = entry;
    }
    return out;
  },
};

export function createSession(id, seed, headerInput = {}, inheritedEventCount = 0, mode = 'create') {
  const header = { ...buildSessionHeader(id, headerInput), ...headerInput, id, version: SESSION_FORMAT_VERSION };
  const log = checkSessionLog(id, header, seed, inheritedEventCount, 'snapshot');
  const data = new ArraySessionData(log, dataService);
  return Session.fromData(data, { mode });
}

export function restoreSession(id, events, headerInput = {}, inheritedEventCount = 0) {
  return createSession(id, events, headerInput, inheritedEventCount, 'restore');
}
