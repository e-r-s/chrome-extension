import type { ExtensionConfig, RemoteEnvelope } from '../shared/types';
import { isRemoteEnvelope } from '../shared/protocol';

type IncomingHandler = (message: RemoteEnvelope) => Promise<void> | void;

function getExtensionRuntimeId(): string {
  try {
    return chrome.runtime.id || 'unknown';
  } catch {
    return 'unknown';
  }
}

export class TransportClient {
  private ws: WebSocket | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private readonly incomingHandler: IncomingHandler;
  private currentConfig: ExtensionConfig | null = null;
  private readonly queuedMessages: RemoteEnvelope[] = [];
  private readonly extensionClientId = `extension-${getExtensionRuntimeId()}`;
  private static readonly MAX_QUEUE_SIZE = 200;

  constructor(incomingHandler: IncomingHandler) {
    this.incomingHandler = incomingHandler;
  }

  async start(config: ExtensionConfig): Promise<void> {
    this.stop();
    this.currentConfig = config;

    if (config.transport === 'websocket') {
      this.startWebSocket(config);
      return;
    }

    this.startHttpPolling(config);
  }

  stop(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async send(message: RemoteEnvelope): Promise<void> {
    const config = this.currentConfig;
    if (!config || !config.serverUrl) {
      return;
    }

    if (config.transport === 'websocket') {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify(message));
        return;
      }

      this.queueMessage(message);
      return;
    }

    await this.sendHttpMessage(config, message);
  }

  private startWebSocket(config: ExtensionConfig): void {
    const socket = new WebSocket(this.buildSocketUrl(config.serverUrl));
    this.ws = socket;

    socket.onopen = () => {
      const hello: RemoteEnvelope = {
        kind: 'PING',
        payload: { status: 'connected', client: 'chrome-extension' },
        timestamp: Date.now()
      };
      socket.send(JSON.stringify(hello));
      this.flushQueuedMessages(socket);
    };

    socket.onmessage = async (event) => {
      try {
        const raw = JSON.parse(String(event.data)) as unknown;
        if (isRemoteEnvelope(raw)) {
          await this.incomingHandler(raw);
        }
      } catch (error) {
        console.error('Invalid websocket message', error);
      }
    };

    socket.onerror = (error) => {
      console.error('WebSocket error', error);
    };

    socket.onclose = () => {
      this.ws = null;
      globalThis.setTimeout(() => {
        if (this.currentConfig?.transport === 'websocket') {
          this.startWebSocket(this.currentConfig);
        }
      }, 2000);
    };
  }

  private startHttpPolling(config: ExtensionConfig): void {
    const baseUrl = this.resolveHttpBaseUrl(config.serverUrl);
    if (!baseUrl) {
      console.error('HTTP transport requires http(s) URL (or ws/wss convertible URL).', config.serverUrl);
      return;
    }

    const poll = async () => {
      try {
        const response = await fetch(`${baseUrl}/commands`, {
          method: 'GET',
          headers: this.authHeaders(config)
        });

        if (!response.ok) {
          return;
        }

        const body = (await response.json()) as unknown;
        const messages = Array.isArray(body) ? body : [body];

        for (const item of messages) {
          if (isRemoteEnvelope(item)) {
            await this.incomingHandler(item);
          }
        }
      } catch (error) {
        console.error('HTTP polling failed', error);
      }
    };

    void poll();
    this.pollTimer = globalThis.setInterval(poll, Math.max(1000, config.pollIntervalMs));
  }

  private async sendHttpMessage(config: ExtensionConfig, message: RemoteEnvelope): Promise<void> {
    const baseUrl = this.resolveHttpBaseUrl(config.serverUrl);
    if (!baseUrl) {
      console.error('HTTP transport cannot send message because URL is invalid for fetch.', config.serverUrl);
      return;
    }

    const endpoint = `${baseUrl}/events`;
    await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...this.authHeaders(config)
      },
      body: JSON.stringify(message)
    });
  }

  private resolveHttpBaseUrl(serverUrl: string): string | null {
    try {
      const url = new URL(serverUrl);
      if (url.protocol === 'ws:') {
        url.protocol = 'http:';
      } else if (url.protocol === 'wss:') {
        url.protocol = 'https:';
      }

      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return null;
      }

      return url.toString().replace(/\/$/, '');
    } catch {
      return null;
    }
  }

  private buildSocketUrl(serverUrl: string): string {
    try {
      const url = new URL(serverUrl);
      url.searchParams.set('role', 'extension');
      if (!url.searchParams.get('clientId')) {
        url.searchParams.set('clientId', this.extensionClientId);
      }
      return url.toString();
    } catch {
      return serverUrl;
    }
  }

  private queueMessage(message: RemoteEnvelope): void {
    this.queuedMessages.push(message);
    if (this.queuedMessages.length > TransportClient.MAX_QUEUE_SIZE) {
      this.queuedMessages.shift();
    }
  }

  private flushQueuedMessages(socket: WebSocket): void {
    while (this.queuedMessages.length > 0 && socket.readyState === WebSocket.OPEN) {
      const queued = this.queuedMessages.shift();
      if (!queued) {
        break;
      }
      socket.send(JSON.stringify(queued));
    }
  }

  private authHeaders(config: ExtensionConfig): Record<string, string> {
    if (!config.authToken) {
      return {};
    }
    return {
      authorization: `Bearer ${config.authToken}`
    };
  }
}
