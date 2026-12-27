/*
 * A recovery copy belongs to one viewer, project and browser tab. It is never
 * accepted as a version, a permission check or the source of a server write.
 */
export function chatDraftKey(projectId: string, viewerId?: string) {
  return viewerId ? JSON.stringify(['ide.chat.draft', viewerId, projectId]) : undefined;
}

export function readChatDraft(key?: string) {
  try {
    return key ? sessionStorage.getItem(key) : null;
  } catch {
    return null;
  }
}
