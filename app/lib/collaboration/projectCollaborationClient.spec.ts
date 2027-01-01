import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectCollaborationClient, type CollaborationWebSocketLike } from './projectCollaborationClient';

class FakeWebSocket implements CollaborationWebSocketLike {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  listeners = new Map<string, Array<(event: any) => void>>();

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = 3;
    this.emit('close', {});
  }

  addEventListener(type: 'open' | 'message' | 'error' | 'close', listener: (event: any) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, event: any) {
    if (type === 'open') {
      this.readyState = 1;
    }

    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

function fetchTicket() {
  return vi.fn(async () => ({
    ok: true,
    json: async () => ({ websocketUrl: 'ws://api.local/projects/project-1/collaboration/ws?ticket=ticket' }),
  })) as unknown as typeof fetch;
}

describe('ProjectCollaborationClient', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.useRealTimers();
  });

  it('connects with a short-lived ticket and applies realtime collaboration events', async () => {
    const fetchImpl = fetchTicket();

    const client = new ProjectCollaborationClient({
      projectId: 'project-1',
      fetchImpl,
      WebSocketImpl: FakeWebSocket,
      sessionId: 'session-1',
    });

    const snapshots: string[] = [];
    client.subscribe((snapshot) =>
      snapshots.push(`${snapshot.status}:${snapshot.presence.length}:${snapshot.comments.length}`),
    );

    client.connect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    expect(fetchImpl).toHaveBeenCalledWith('/api/projects/project-1/collaboration-ws?sessionId=session-1', {
      headers: { accept: 'application/json' },
    });
    FakeWebSocket.instances[0].emit('open', {});
    expect(client.snapshot.ready).toBe(false);
    FakeWebSocket.instances[0].emit('message', {
      data: JSON.stringify({
        type: 'collaboration.ready',
        projectId: 'project-1',
        presence: [{ sessionId: 'session-1', userId: 'user-1' }],
        comments: [],
      }),
    });
    FakeWebSocket.instances[0].emit('message', {
      data: JSON.stringify({
        type: 'comment.create',
        comment: { id: 'comment-1', body: 'Review this', userId: 'user-2' },
      }),
    });

    expect(client.snapshot.status).toBe('connected');
    expect(client.snapshot.ready).toBe(true);
    expect(client.snapshot.presence).toHaveLength(1);
    expect(client.snapshot.comments[0].body).toBe('Review this');
    expect(snapshots).toContain('connected:1:1');
  });

  it('reconnects after a collaboration socket disconnect and resends latest presence', async () => {
    vi.useFakeTimers();

    const client = new ProjectCollaborationClient({
      projectId: 'project-1',
      fetchImpl: fetchTicket(),
      WebSocketImpl: FakeWebSocket,
      sessionId: 'session-1',
      minReconnectDelayMs: 10,
      maxReconnectDelayMs: 10,
    });

    client.connect();
    await vi.advanceTimersByTimeAsync(0);
    FakeWebSocket.instances[0].emit('open', {});
    client.updatePresence({ filePath: 'src/App.tsx', cursor: { line: 4, column: 2 } });
    expect(JSON.parse(FakeWebSocket.instances[0].sent.at(-1)!).payload.filePath).toBe('src/App.tsx');

    FakeWebSocket.instances[0].emit('close', {});
    await vi.advanceTimersByTimeAsync(10);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    FakeWebSocket.instances[1].emit('open', {});

    expect(JSON.parse(FakeWebSocket.instances[1].sent.at(-1)!).payload).toMatchObject({
      filePath: 'src/App.tsx',
      cursor: { line: 4, column: 2 },
    });
    expect(client.snapshot.status).toBe('connected');
  });

  it.each(['close', 'error'])('requires a new ready after %s and ignores retired socket events', async (reason) => {
    vi.useFakeTimers();

    const client = new ProjectCollaborationClient({
      projectId: 'project-1',
      fetchImpl: fetchTicket(),
      WebSocketImpl: FakeWebSocket,
      minReconnectDelayMs: 10,
    });

    const alice = { sessionId: 'a', userId: 'alice' };
    const ready = { type: 'collaboration.ready', projectId: 'project-1', presence: [alice] };
    const send = (socket: FakeWebSocket, event: unknown) => socket.emit('message', { data: JSON.stringify(event) });
    client.connect();
    await vi.advanceTimersByTimeAsync(0);

    const first = FakeWebSocket.instances[0];
    expect(client.snapshot).toMatchObject({ status: 'connecting', ready: false });
    first.emit('open', {});
    send(first, { ...ready, projectId: 'project-2' });
    send(first, { ...ready, presence: undefined });
    send(first, { type: 'comment.create', comment: { id: 'early', body: 'test' } });
    expect(client.snapshot).toMatchObject({ status: 'connected', ready: false, presence: [] });
    send(first, ready);
    expect(client.snapshot).toMatchObject({ ready: true, presence: [alice], comments: [{ id: 'early' }] });
    send(first, { type: 'presence.leave', sessionId: 'a' });
    send(first, ready);
    expect(client.snapshot).toMatchObject({ ready: true, presence: [] });
    first.emit(reason, {});
    send(first, ready);
    expect(client.snapshot).toMatchObject({ ready: false, presence: [] });
    await vi.advanceTimersByTimeAsync(10);

    const second = FakeWebSocket.instances[1];
    second.emit('open', {});
    send(first, ready);
    first.emit('close', {});
    expect(client.snapshot).toMatchObject({ status: 'connected', ready: false, presence: [] });
    send(second, { ...ready, presence: [] });
    send(first, { type: 'presence.join', presence: alice });
    expect(client.snapshot).toMatchObject({ ready: true, presence: [] });
    send(second, { type: 'presence.join', presence: alice });
    expect(client.snapshot).toMatchObject({ ready: true, presence: [alice] });
    client.close();
    expect(client.snapshot).toMatchObject({ status: 'closed', ready: false });
  });

  it('times out an open socket without ready, retries and ignores its late snapshot', async () => {
    vi.useFakeTimers();

    const client = new ProjectCollaborationClient({
      projectId: 'project-1',
      fetchImpl: fetchTicket(),
      WebSocketImpl: FakeWebSocket,
      connectTimeoutMs: 30,
      minReconnectDelayMs: 10,
    });
    client.connect();
    await vi.advanceTimersByTimeAsync(0);

    const first = FakeWebSocket.instances[0];
    first.emit('open', {});
    await vi.advanceTimersByTimeAsync(30);
    first.emit('message', {
      data: JSON.stringify({ type: 'collaboration.ready', projectId: 'project-1', presence: [] }),
    });
    expect(client.snapshot).toMatchObject({ ready: false, status: 'error', errorCode: 'timeout' });
    await vi.advanceTimersByTimeAsync(10);
    expect(FakeWebSocket.instances).toHaveLength(2);
    client.close();
  });

  it('ignores a late ticket from a closed cycle after the same client reconnects', async () => {
    vi.useFakeTimers();

    let resolveFirst!: (response: Response) => void;

    const delayed = new Promise<Response>((resolve) => {
      resolveFirst = resolve;
    });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(delayed)
      .mockResolvedValueOnce(Response.json({ websocketUrl: 'ws://localhost/current' }));

    const client = new ProjectCollaborationClient({ projectId: 'project-1', fetchImpl, WebSocketImpl: FakeWebSocket });
    client.connect();
    client.close();
    client.connect();
    await vi.advanceTimersByTimeAsync(0);

    const current = FakeWebSocket.instances[0];
    current.emit('open', {});
    current.emit('message', {
      data: JSON.stringify({ type: 'collaboration.ready', projectId: 'project-1', presence: [] }),
    });
    resolveFirst(Response.json({ websocketUrl: 'ws://localhost/obsolete' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(client.snapshot).toMatchObject({ status: 'connected', ready: true });
    client.close();
  });

  it('stores a stable error code instead of exposing collaboration ticket details', async () => {
    const client = new ProjectCollaborationClient({
      projectId: 'project-1',
      fetchImpl: vi.fn(async () => ({ ok: false, status: 503 })) as unknown as typeof fetch,
      WebSocketImpl: FakeWebSocket,
      sessionId: 'session-1',
      minReconnectDelayMs: 60_000,
      maxReconnectDelayMs: 60_000,
    });

    client.connect();

    await vi.waitFor(() => expect(client.snapshot.status).toBe('error'));
    expect(client.snapshot).toMatchObject({ errorCode: 'connectionFailed', error: undefined });
    expect(JSON.stringify(client.snapshot)).not.toContain('503');
    client.close();
  });
});
