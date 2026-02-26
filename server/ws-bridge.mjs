import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { randomUUID } from 'node:crypto';

const port = Number(process.env.PORT ?? 8787);

/** @type {Map<string, { id: string, role: string, ws: import('ws').WebSocket, connectedAt: number }>} */
const clients = new Map();
/** @type {Array<Record<string, unknown>>} */
const commandQueue = [];

function json(res, code, payload) {
  res.writeHead(code, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type,authorization'
  });
  res.end(JSON.stringify(payload));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }
  return JSON.parse(raw);
}

function send(client, message) {
  if (client.ws.readyState !== 1) {
    return false;
  }
  client.ws.send(JSON.stringify(message));
  return true;
}

function routeMessage(sender, message) {
  const envelope = {
    ...message,
    timestamp: Number(message.timestamp ?? Date.now()),
    relay: {
      fromClientId: sender.id,
      fromRole: sender.role
    }
  };

  const targetClientId = typeof message.toClientId === 'string' ? message.toClientId : null;
  const targetRole = typeof message.toRole === 'string' ? message.toRole : null;

  if (targetClientId) {
    const target = clients.get(targetClientId);
    if (target) {
      return send(target, envelope) ? 1 : 0;
    }
  }

  let delivered = 0;

  for (const client of clients.values()) {
    if (client.id === sender.id) {
      continue;
    }

    if (targetRole && client.role !== targetRole) {
      continue;
    }

    if (!targetRole && !targetClientId) {
      if (sender.role === 'extension' && client.role !== 'app') {
        continue;
      }
      if (sender.role !== 'extension' && client.role !== 'extension') {
        continue;
      }
    }

    if (send(client, envelope)) {
      delivered += 1;
    }
  }

  if (delivered === 0 && envelope.kind === 'COMMAND' && sender.role !== 'extension') {
    commandQueue.push(envelope);
    if (commandQueue.length > 500) {
      commandQueue.shift();
    }
  }

  return delivered;
}

function emitToRole(role, message) {
  let delivered = 0;
  for (const client of clients.values()) {
    if (client.role !== role) {
      continue;
    }
    if (send(client, message)) {
      delivered += 1;
    }
  }
  return delivered;
}

const httpServer = createServer(async (req, res) => {
  if (!req.url || !req.method) {
    json(res, 404, { ok: false, error: 'Not found' });
    return;
  }

  if (req.method === 'OPTIONS') {
    json(res, 204, {});
    return;
  }

  const url = new URL(req.url, `http://localhost:${port}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    json(res, 200, {
      ok: true,
      port,
      clients: clients.size,
      queuedCommands: commandQueue.length,
      now: new Date().toISOString()
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/clients') {
    json(res, 200, {
      ok: true,
      clients: Array.from(clients.values()).map((client) => ({
        id: client.id,
        role: client.role,
        connectedAt: client.connectedAt
      }))
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/commands') {
    const batch = commandQueue.splice(0, commandQueue.length);
    json(res, 200, batch);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/events') {
    try {
      const body = await readBody(req);
      emitToRole('app', body);
      json(res, 200, { ok: true });
    } catch (error) {
      json(res, 400, {
        ok: false,
        error: error instanceof Error ? error.message : 'Invalid JSON payload'
      });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/chat') {
    try {
      const body = await readBody(req);
      const prompt = String(body.prompt ?? '');
      const context = String(body.context ?? '');
      const mode = String(body.mode ?? 'chat');

      const summary = context.replace(/\s+/g, ' ').slice(0, 500);
      json(res, 200, {
        text: `[local-ws-server:${mode}] ${prompt ? `Prompt: ${prompt}. ` : ''}${summary ? `Context: ${summary}` : 'No context provided.'}`
      });
    } catch (error) {
      json(res, 400, {
        ok: false,
        error: error instanceof Error ? error.message : 'Invalid chat payload'
      });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/send') {
    try {
      const body = await readBody(req);
      const kind = String(body.kind ?? 'COMMAND');
      const message = {
        kind,
        requestId: String(body.requestId ?? randomUUID()),
        command: body.command,
        payload: body.payload,
        toRole: body.toRole,
        toClientId: body.toClientId,
        timestamp: Date.now()
      };

      const delivered = emitToRole('extension', message);
      if (delivered === 0 && kind === 'COMMAND') {
        commandQueue.push(message);
      }

      json(res, 200, {
        ok: true,
        delivered,
        queuedCommands: commandQueue.length
      });
    } catch (error) {
      json(res, 400, {
        ok: false,
        error: error instanceof Error ? error.message : 'Invalid send payload'
      });
    }
    return;
  }

  json(res, 404, { ok: false, error: 'Not found' });
});

const wsServer = new WebSocketServer({ server: httpServer });

wsServer.on('connection', (ws, req) => {
  const base = new URL(req.url ?? '/', `http://localhost:${port}`);
  const role = base.searchParams.get('role') ?? 'app';
  const id = base.searchParams.get('clientId') ?? randomUUID();

  const client = {
    id,
    role,
    ws,
    connectedAt: Date.now()
  };

  clients.set(id, client);

  ws.send(
    JSON.stringify({
      kind: 'SYSTEM',
      message: 'connected',
      clientId: id,
      role,
      timestamp: Date.now()
    })
  );

  ws.on('message', (raw) => {
    try {
      const parsed = JSON.parse(String(raw));
      routeMessage(client, parsed);
    } catch (error) {
      ws.send(
        JSON.stringify({
          kind: 'SYSTEM',
          level: 'error',
          message: error instanceof Error ? error.message : 'Invalid JSON'
        })
      );
    }
  });

  ws.on('close', () => {
    clients.delete(id);
  });

  ws.on('error', () => {
    clients.delete(id);
  });
});

httpServer.listen(port, () => {
  console.log(`[ws-bridge] listening on ws://localhost:${port}`);
  console.log(`[ws-bridge] health endpoint: http://localhost:${port}/health`);
});
