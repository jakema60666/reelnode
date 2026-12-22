/**
 * 实时 SSE 事件总线：单调 graphRevision 递增、忽略同 clientId 回声、乱序时触发快照重同步
 */
export class GraphEventBus {
  constructor() {
    this.revisions = new Map();
    this.listeners = new Set();
  }
  emit(projectId, patch, clientId = 'server') {
    const rev = (this.revisions.get(projectId) || 0) + 1;
    this.revisions.set(projectId, rev);
    const event = { projectId, graphRevision: rev, clientId, patch, ts: Date.now() };
    for (const cb of [...this.listeners]) {
      try {
        cb(event);
      } catch {
        this.listeners.delete(cb);
      }
    }
    return event;
  }
  get subscriberCount() {
    return this.listeners.size;
  }
  subscribe(cb) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}

export function applyIncomingEvent(localRev, localClientId, event) {
  if (event.clientId && event.clientId === localClientId) {
    return { action: 'ignore_echo', revision: localRev };
  }
  if (event.graphRevision <= localRev) {
    return { action: 'ignore_stale', revision: localRev };
  }
  if (event.graphRevision > localRev + 1) {
    return { action: 'resync_snapshot', revision: event.graphRevision };
  }
  return { action: 'apply_patch', revision: event.graphRevision, patch: event.patch };
}
