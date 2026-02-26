import type {
  ChatRequest,
  ChatResponse,
  CommandResult,
  ExtensionConfig,
  NetworkEventPayload,
  PageEventPayload,
  RemoteCommand
} from '../shared/types';
import type { ExtensionRuntimeMessage, RuntimeResponse } from '../shared/protocol';
import { createChatPayload } from '../shared/protocol';
import { executeCommand } from './commands';
import { getConfig, setConfig } from './storage';
import { TransportClient } from './transport';

let cachedConfig: ExtensionConfig;

const transport = new TransportClient(async (incoming) => {
  if (incoming.kind === 'COMMAND' && incoming.command) {
    const result = await executeCommandWithPolicy(incoming.command);
    await transport.send({
      kind: 'COMMAND_RESULT',
      requestId: incoming.requestId,
      payload: result,
      timestamp: Date.now()
    });
    return;
  }

  if (incoming.kind === 'PING') {
    await transport.send({
      kind: 'PING',
      payload: { status: 'alive' },
      timestamp: Date.now()
    });
  }
});

async function boot(): Promise<void> {
  cachedConfig = await getConfig();
  await transport.start(cachedConfig);
}

async function notify(title: string, message: string): Promise<void> {
  await chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icon-128.png',
    title,
    message
  });
}

async function postCommand(command: RemoteCommand): Promise<CommandResult> {
  const result = await executeCommandWithPolicy(command);

  await transport.send({
    kind: 'COMMAND_RESULT',
    payload: result,
    timestamp: Date.now()
  });

  return result;
}

async function executeCommandWithPolicy(command: RemoteCommand): Promise<CommandResult> {
  const config = cachedConfig ?? (await getConfig());
  cachedConfig = config;

  if (command.type === 'RUN_JS' && !config.allowRemoteCodeExecution) {
    return {
      ok: false,
      commandId: command.id,
      type: command.type,
      error: 'RUN_JS is blocked. Enable "Allow remote code execution" in Settings first.'
    };
  }

  return executeCommand(command);
}

async function sendPageEvent(payload: PageEventPayload): Promise<void> {
  await transport.send({
    kind: 'PAGE_EVENT',
    payload,
    timestamp: Date.now()
  });
}

async function sendNetworkEvent(payload: NetworkEventPayload): Promise<void> {
  await transport.send({
    kind: 'NETWORK_EVENT',
    payload,
    timestamp: Date.now()
  });
}

async function chatWithServer(input: ChatRequest): Promise<ChatResponse> {
  const config = cachedConfig ?? (await getConfig());

  if (config.transport === 'http') {
    const endpoint = `${config.serverUrl.replace(/\/$/, '')}/chat`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.authToken ? { authorization: `Bearer ${config.authToken}` } : {})
      },
      body: JSON.stringify(createChatPayload(input))
    });

    if (response.ok) {
      const data = (await response.json()) as { text?: string };
      return {
        text: data.text ?? 'No text returned by server.',
        source: 'server'
      };
    }
  }

  return {
    text: 'Server chat endpoint not available. Configure HTTP transport and /chat endpoint.',
    source: 'local-fallback'
  };
}

chrome.runtime.onInstalled.addListener(async () => {
  await boot();
  await notify('Automation Hub', 'Extension installed and ready.');
});

chrome.runtime.onStartup.addListener(() => {
  void boot();
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  if (!cachedConfig?.collectVisitedPageData) {
    return;
  }

  const tab = await chrome.tabs.get(tabId);
  if (!tab.url) {
    return;
  }

  await sendPageEvent({
    tabId,
    url: tab.url,
    title: tab.title ?? '',
    timestamp: Date.now()
  });
});

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status !== 'complete' || !tab.url || !cachedConfig?.collectVisitedPageData) {
    return;
  }

  await sendPageEvent({
    tabId,
    url: tab.url,
    title: tab.title ?? '',
    timestamp: Date.now()
  });
});

chrome.webRequest.onCompleted.addListener(
  async (details) => {
    if (!cachedConfig?.collectNetworkEvents) {
      return;
    }

    if (details.tabId < 0) {
      return;
    }

    await sendNetworkEvent({
      tabId: details.tabId,
      url: details.url,
      method: details.method,
      statusCode: details.statusCode,
      type: details.type,
      timestamp: Date.now()
    });
  },
  { urls: ['<all_urls>'] }
);

chrome.runtime.onMessage.addListener((message: ExtensionRuntimeMessage, _sender, sendResponse) => {
  const run = async (): Promise<RuntimeResponse> => {
    if (message.type === 'GET_CONFIG') {
      const config = await getConfig();
      cachedConfig = config;
      return { ok: true, data: config };
    }

    if (message.type === 'SET_CONFIG') {
      const input = message.payload as ExtensionConfig;
      await setConfig(input);
      cachedConfig = input;
      await transport.start(input);
      return { ok: true, data: input };
    }

    if (message.type === 'EXECUTE_COMMAND') {
      const command = message.payload as RemoteCommand;
      const result = await postCommand(command);
      return { ok: true, data: result };
    }

    if (message.type === 'CHAT_REQUEST') {
      const input = message.payload as ChatRequest;
      const result = await chatWithServer(input);
      return { ok: true, data: result };
    }

    if (message.type === 'GET_ACTIVE_TAB_CONTEXT') {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab?.id || !tab.url) {
        return { ok: false, error: 'No active tab.' };
      }

      return {
        ok: true,
        data: {
          tabId: tab.id,
          url: tab.url,
          title: tab.title ?? ''
        }
      };
    }

    if (message.type === 'OPEN_SIDE_PANEL') {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tab?.id) {
        await chrome.sidePanel.open({ tabId: tab.id });
      }
      return { ok: true };
    }

    return { ok: false, error: 'Unsupported message' };
  };

  void run()
    .then((response) => sendResponse(response))
    .catch((error: unknown) => {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : 'Unknown runtime error'
      } satisfies RuntimeResponse);
    });

  return true;
});

void boot();
