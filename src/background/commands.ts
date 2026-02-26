import type {
  CommandResult,
  ContentCommandMessage,
  ContentCommandResponse,
  RemoteCommand
} from '../shared/types';

async function getActiveTabId(): Promise<number> {
  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!activeTab?.id) {
    throw new Error('No active tab found');
  }
  return activeTab.id;
}

async function sendToContentScript(tabId: number, command: RemoteCommand): Promise<ContentCommandResponse> {
  const message: ContentCommandMessage = {
    scope: 'CONTENT_COMMAND',
    command
  };

  try {
    const response = (await chrome.tabs.sendMessage(tabId, message)) as ContentCommandResponse;
    if (!response) {
      return { ok: false, error: 'No response from content script' };
    }
    return response;
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Failed to reach content script'
    };
  }
}

export async function executeCommand(command: RemoteCommand): Promise<CommandResult> {
  try {
    const type = command.type;
    const payload = command.payload ?? {};

    if (type === 'OPEN_TAB') {
      const url = String(payload.url ?? 'about:blank');
      const tab = await chrome.tabs.create({ url, active: true });
      return {
        ok: true,
        commandId: command.id,
        type,
        data: { tabId: tab.id, url: tab.url }
      };
    }

    if (type === 'NOTIFY') {
      const title = String(payload.title ?? 'Automation Hub');
      const message = String(payload.message ?? '');
      await chrome.notifications.create({
        type: 'basic',
        iconUrl: 'icon-128.png',
        title,
        message
      });

      return {
        ok: true,
        commandId: command.id,
        type,
        data: { title, delivered: true }
      };
    }

    if (type === 'NAVIGATE') {
      const tabId = command.tabId ?? (await getActiveTabId());
      const url = String(payload.url ?? 'about:blank');
      await chrome.tabs.update(tabId, { url });
      return {
        ok: true,
        commandId: command.id,
        type,
        data: { tabId, url }
      };
    }

    if (type === 'RELOAD') {
      const tabId = command.tabId ?? (await getActiveTabId());
      await chrome.tabs.reload(tabId);
      return {
        ok: true,
        commandId: command.id,
        type,
        data: { tabId }
      };
    }

    if (type === 'SCREENSHOT') {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const windowId = activeTab?.windowId ?? chrome.windows.WINDOW_ID_CURRENT;
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
      return {
        ok: true,
        commandId: command.id,
        type,
        data: { image: dataUrl }
      };
    }

    if (type === 'WAIT_FOR_PAGE_LOAD') {
      const tabId = command.tabId ?? (await getActiveTabId());
      const timeoutMs = Number(payload.timeoutMs ?? 15000);

      const completed = await new Promise<boolean>((resolve) => {
        const timeout = globalThis.setTimeout(() => {
          chrome.tabs.onUpdated.removeListener(listener);
          resolve(false);
        }, timeoutMs);

        const listener = (updatedTabId: number, info: { status?: string }) => {
          if (updatedTabId === tabId && info.status === 'complete') {
            clearTimeout(timeout);
            chrome.tabs.onUpdated.removeListener(listener);
            resolve(true);
          }
        };

        chrome.tabs.onUpdated.addListener(listener);
      });

      return {
        ok: completed,
        commandId: command.id,
        type,
        data: { tabId, completed },
        error: completed ? undefined : `Timed out after ${timeoutMs}ms`
      };
    }

    const tabId = command.tabId ?? (await getActiveTabId());
    const response = await sendToContentScript(tabId, command);

    return {
      ok: response.ok,
      commandId: command.id,
      type,
      data: response.data,
      error: response.error
    };
  } catch (error) {
    return {
      ok: false,
      commandId: command.id,
      type: command.type,
      error: error instanceof Error ? error.message : 'Unknown command error'
    };
  }
}
