/*
 * The editor has one active identity per document. Bind it from the loader
 * before effects start reading history. Never use this value as authorization.
 */
let viewer: string | undefined;

export function bindHistoryViewer(id?: string) {
  viewer = id;
}

export function historyViewer() {
  return viewer;
}

export function historyRecordId(id: string, projectId?: string, viewerId?: string, conversationId?: string) {
  return projectId && viewerId ? JSON.stringify([projectId, id, conversationId ?? null]) : id;
}
