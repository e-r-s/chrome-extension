import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TransportClient } from './transport';
import type { ExtensionConfig, RemoteEnvelope } from '../shared/types';

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: ((this: WebSocket, ev: Event) => unknown) | null = null;
  onmessage: ((this: WebSocket, ev: MessageEvent) => unknown) | null = null;
  onerror: ((this: WebSocket, ev: Event) => unknown) | null = null;
  onclose: ((this: WebSocket, ev: CloseEvent) => unknown) | null = null;

  constructor(url: string) {
    void url;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = MockWebSocket.CLOSED;
  }

  triggerOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.call(this as unknown as WebSocket, new Event('open'));
  }
}

describe('background/transport', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  let socket: MockWebSocket;

  beforeEach(() => {
    fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => []
    });
    vi.stubGlobal('fetch', fetchSpy);

    const webSocketCtor = vi.fn((url: string) => {
      socket = new MockWebSocket(url);
      return socket;
    }) as unknown as typeof WebSocket;

    (webSocketCtor as unknown as { OPEN: number }).OPEN = MockWebSocket.OPEN;
    vi.stubGlobal('WebSocket', webSocketCtor);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('does not fallback to fetch when websocket is not open', async () => {
    const client = new TransportClient(() => undefined);
    const config: ExtensionConfig = {
      transport: 'websocket',
      serverUrl: 'ws://localhost:8787',
      pollIntervalMs: 2000,
      authToken: '',
      collectVisitedPageData: true,
      collectNetworkEvents: true,
      allowRemoteCodeExecution: false
    };

    await client.start(config);

    const payload: RemoteEnvelope = {
      kind: 'PING',
      payload: { from: 'test' },
      timestamp: Date.now()
    };

    await client.send(payload);

    expect(fetchSpy).not.toHaveBeenCalled();

    socket.triggerOpen();

    expect(socket.sent.length).toBeGreaterThanOrEqual(2);
    expect(socket.sent.some((line) => line.includes('"from":"test"'))).toBe(true);

    client.stop();
  });

  it('converts ws url to http endpoints in http mode', async () => {
    const client = new TransportClient(() => undefined);
    const config: ExtensionConfig = {
      transport: 'http',
      serverUrl: 'ws://localhost:8787',
      pollIntervalMs: 2000,
      authToken: '',
      collectVisitedPageData: true,
      collectNetworkEvents: true,
      allowRemoteCodeExecution: false
    };

    await client.start(config);

    await client.send({
      kind: 'PING',
      payload: { check: true },
      timestamp: Date.now()
    });

    const calledUrls = fetchSpy.mock.calls.map((call) => String(call[0]));

    expect(calledUrls.some((url) => url.startsWith('http://localhost:8787/commands'))).toBe(true);
    expect(calledUrls.some((url) => url.startsWith('http://localhost:8787/events'))).toBe(true);

    client.stop();
  });
});
