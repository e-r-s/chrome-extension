import type { ContentCommandMessage, ContentCommandResponse } from '../shared/types';
import { runDomCommand } from './engine';

chrome.runtime.onMessage.addListener((message: ContentCommandMessage, _sender, sendResponse) => {
  if (!message || message.scope !== 'CONTENT_COMMAND') {
    return;
  }

  void runDomCommand(message.command)
    .then((response) => sendResponse(response))
    .catch((error: unknown) => {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : 'Unknown content script error'
      } satisfies ContentCommandResponse);
    });

  return true;
});
