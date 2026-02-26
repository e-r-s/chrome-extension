export type TransportMode = 'websocket' | 'http';

export interface ExtensionConfig {
  transport: TransportMode;
  serverUrl: string;
  pollIntervalMs: number;
  authToken?: string;
  collectVisitedPageData: boolean;
  collectNetworkEvents: boolean;
  allowRemoteCodeExecution: boolean;
}

export const defaultConfig: ExtensionConfig = {
  transport: (import.meta.env.VITE_DEFAULT_TRANSPORT as TransportMode) ?? 'websocket',
  serverUrl: import.meta.env.VITE_DEFAULT_SERVER_URL ?? 'ws://localhost:8787',
  pollIntervalMs: Number(import.meta.env.VITE_DEFAULT_POLL_INTERVAL_MS ?? 5000),
  authToken: '',
  collectVisitedPageData: true,
  collectNetworkEvents: true,
  allowRemoteCodeExecution: false
};

export type CommandType =
  | 'OPEN_TAB'
  | 'NAVIGATE'
  | 'RELOAD'
  | 'NOTIFY'
  | 'RUN_JS'
  | 'FIND_PLACEHOLDER_AND_TYPE_ENTER'
  | 'REMOVE_TEXT_AND_ADD_TURN_NAV'
  | 'CLICK'
  | 'TYPE'
  | 'GET_HTML'
  | 'SCREENSHOT'
  | 'FIND_TEXT'
  | 'WAIT_FOR_ELEMENT'
  | 'WAIT_FOR_PAGE_LOAD'
  | 'WAIT_FOR_TEXT_CHANGE'
  | 'WAIT_FOR_ELEMENT_CHANGE'
  | 'WAIT_FOR_IMAGE_LOAD'
  | 'WAIT_FOR_ELEMENT_GONE'
  | 'SET_CSS'
  | 'SET_CONTENT'
  | 'GET_PAGE_MARKDOWN'
  | 'GET_STORAGE'
  | 'SET_STORAGE'
  | 'GET_PAGE_SOURCES'
  | 'GET_RUNTIME_SNAPSHOT';

export interface RemoteCommand {
  id: string;
  type: CommandType;
  tabId?: number;
  payload?: Record<string, unknown>;
}

export interface RemoteEnvelope {
  kind:
    | 'COMMAND'
    | 'COMMAND_RESULT'
    | 'PAGE_EVENT'
    | 'NETWORK_EVENT'
    | 'CHAT_REQUEST'
    | 'CHAT_RESPONSE'
    | 'PING';
  requestId?: string;
  command?: RemoteCommand;
  payload?: unknown;
  timestamp?: number;
}

export interface CommandResult {
  ok: boolean;
  commandId: string;
  type: CommandType;
  data?: unknown;
  error?: string;
}

export interface PageEventPayload {
  tabId: number;
  url: string;
  title: string;
  timestamp: number;
}

export interface NetworkEventPayload {
  tabId: number;
  url: string;
  method: string;
  statusCode?: number;
  type: string;
  timestamp: number;
}

export interface ChatRequest {
  prompt: string;
  context: string;
  mode: 'chat' | 'markdown' | 'graph' | 'summary' | 'logic';
}

export interface ChatResponse {
  text: string;
  source?: 'server' | 'local-fallback';
}

export interface ContentCommandMessage {
  scope: 'CONTENT_COMMAND';
  command: RemoteCommand;
}

export interface ContentCommandResponse {
  ok: boolean;
  data?: unknown;
  error?: string;
}
