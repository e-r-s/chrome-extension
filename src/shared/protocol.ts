import type {
  ChatRequest,
  ChatResponse,
  CommandResult,
  ExtensionConfig,
  RemoteEnvelope
} from './types';

export interface ExtensionRuntimeMessage {
  type:
    | 'GET_CONFIG'
    | 'SET_CONFIG'
    | 'EXECUTE_COMMAND'
    | 'CHAT_REQUEST'
    | 'GET_ACTIVE_TAB_CONTEXT'
    | 'OPEN_SIDE_PANEL';
  payload?: unknown;
}

export interface ActiveTabContext {
  tabId: number;
  url: string;
  title: string;
}

export type RuntimeResponse =
  | { ok: true; data?: ExtensionConfig | CommandResult | ChatResponse | ActiveTabContext | unknown }
  | { ok: false; error: string };

export function isRemoteEnvelope(value: unknown): value is RemoteEnvelope {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const maybe = value as RemoteEnvelope;
  return typeof maybe.kind === 'string';
}

export function createChatPayload(chat: ChatRequest): Record<string, unknown> {
  return {
    prompt: chat.prompt,
    context: chat.context,
    mode: chat.mode
  };
}
