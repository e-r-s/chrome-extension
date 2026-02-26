# Automation Hub Chrome Extension (MV3)

Chrome extension + local WebSocket bridge server for browser automation workflows.

## What is included

- MV3 extension: background service worker, content script, side panel UI
- Side panel top tabs:
  - `AI Chat`
  - `Restructure Content`
  - `Combos`
  - `Jobs`
  - `Settings`
- Configurable transport: `websocket` or `http`
- Command execution engine for page actions and waits
- Passive network metadata events (`webRequest`)
- Markdown/graph/summary/logic views of page content
- Markdown extraction pipeline uses `@mozilla/readability` + `turndown` + `turndown-plugin-gfm`
- Local WebSocket bridge server to route messages between extension and user apps

## Important limits

This project does not implement true HTTPS/WSS man-in-the-middle decryption.
Browser security model and page CORS policies still apply.

## Quick start

```bash
npm install
npm run build
```

Load extension:

1. Open `chrome://extensions`
2. Enable `Developer mode`
3. Click `Load unpacked`
4. Select `dist/`

## Run dev hot reload

```bash
npm run dev
```

CRX plugin output will tell you to load `dist` as unpacked.

## Run local WebSocket bridge server

```bash
npm run server:ws
```

Server defaults:

- WebSocket: `ws://localhost:8787`
- Health: `http://localhost:8787/health`
- Clients: `http://localhost:8787/clients`

## Server message routing

Connect clients with query params:

- Extension client: `ws://localhost:8787?role=extension&clientId=ext-1`
- App client: `ws://localhost:8787?role=app&clientId=my-app`

Routing behavior:

- By default, `app -> extension` and `extension -> app`
- Optional envelope fields:
  - `toRole`
  - `toClientId`

## HTTP compatibility endpoints

For HTTP transport mode:

- `GET /commands`
- `POST /events`
- `POST /chat`

Utility endpoint:

- `POST /send` to push command/event payloads to extension clients

## Extension command envelope

```json
{
  "kind": "COMMAND",
  "requestId": "req-1",
  "command": {
    "id": "cmd-1",
    "type": "CLICK",
    "tabId": 123,
    "payload": { "selector": "button.submit" }
  }
}
```

## Supported command types

- `OPEN_TAB`
- `NAVIGATE`
- `RELOAD`
- `NOTIFY`
- `RUN_JS` (guarded by Settings toggle)
- `FIND_PLACEHOLDER_AND_TYPE_ENTER`
- `REMOVE_TEXT_AND_ADD_TURN_NAV`
- `CLICK`
- `TYPE`
- `GET_HTML`
- `SCREENSHOT`
- `FIND_TEXT`
- `WAIT_FOR_ELEMENT`
- `WAIT_FOR_PAGE_LOAD`
- `WAIT_FOR_TEXT_CHANGE`
- `WAIT_FOR_ELEMENT_CHANGE`
- `WAIT_FOR_IMAGE_LOAD`
- `WAIT_FOR_ELEMENT_GONE`
- `SET_CSS`
- `SET_CONTENT`
- `GET_PAGE_MARKDOWN`
- `GET_STORAGE`
- `SET_STORAGE`
- `GET_PAGE_SOURCES`
- `GET_RUNTIME_SNAPSHOT`

## Side panel tabs

### AI Chat

- ChatGPT-style messages
- Auto-grow composer
- Session sidebar to create/switch chat sessions
- Top-left toggle button to show/hide session sidebar

### Restructure Content

- Markdown
- Graph (flow/mindmap text)
- Summarized output
- Mistakes/logic hints

### Combos

- Upload `.js` files as reusable combo scripts
- Each combo creates a run button entry
- Click a combo to execute its `run(api, ctx)` logic
- Optional `condition(ctx)` is supported
- Default built-ins are created on first load:
  - Ask Anything placeholder -> type `test` -> Enter
  - Remove info text + add right-side `[data-turn="user"]` dot navigator

### Jobs

- User-defined JS job scripts with two functions:
  - `condition(ctx)`
  - `run(api, ctx)`
- Auto-run by interval when enabled
- `Run Once` manual trigger

### Settings

- Transport URL/mode/auth/poll interval
- Data collection toggles
- `Allow remote RUN_JS command execution` toggle
