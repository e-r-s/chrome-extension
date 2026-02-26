import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeCommand } from './commands';
import type { RemoteCommand } from '../shared/types';

function makeCommand(type: RemoteCommand['type'], payload: Record<string, unknown> = {}): RemoteCommand {
  return {
    id: crypto.randomUUID(),
    type,
    payload
  };
}

describe('background/commands', () => {
  let onUpdatedListener: ((tabId: number, info: { status?: string }) => void) | null = null;

  beforeEach(() => {
    onUpdatedListener = null;

    const chromeMock = {
      windows: {
        WINDOW_ID_CURRENT: -2
      },
      notifications: {
        create: vi.fn().mockResolvedValue('notif-id')
      },
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 7, windowId: 11 }]),
        create: vi.fn().mockResolvedValue({ id: 99, url: 'https://example.com' }),
        update: vi.fn().mockResolvedValue(undefined),
        reload: vi.fn().mockResolvedValue(undefined),
        captureVisibleTab: vi.fn().mockResolvedValue('data:image/png;base64,test'),
        sendMessage: vi.fn().mockResolvedValue({ ok: true, data: { done: true } }),
        onUpdated: {
          addListener: vi.fn((listener: (tabId: number, info: { status?: string }) => void) => {
            onUpdatedListener = listener;
          }),
          removeListener: vi.fn((listener: (tabId: number, info: { status?: string }) => void) => {
            if (onUpdatedListener === listener) {
              onUpdatedListener = null;
            }
          })
        }
      }
    };

    vi.stubGlobal('chrome', chromeMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens a new tab', async () => {
    const result = await executeCommand(makeCommand('OPEN_TAB', { url: 'https://example.com' }));

    expect(result.ok).toBe(true);
    expect(result.type).toBe('OPEN_TAB');
    expect(result.data).toEqual({ tabId: 99, url: 'https://example.com' });
  });

  it('captures screenshot from active window', async () => {
    const result = await executeCommand(makeCommand('SCREENSHOT'));

    expect(result.ok).toBe(true);
    expect(result.type).toBe('SCREENSHOT');
    expect((result.data as { image: string }).image).toContain('data:image/png');
  });

  it('forwards dom commands to content script', async () => {
    const result = await executeCommand(makeCommand('CLICK', { selector: '#x' }));

    expect(result.ok).toBe(true);
    expect(result.type).toBe('CLICK');
    expect(result.data).toEqual({ done: true });
  });

  it('creates user notification from command', async () => {
    const result = await executeCommand(
      makeCommand('NOTIFY', {
        title: 'Job finished',
        message: 'Automation completed successfully'
      })
    );

    expect(result.ok).toBe(true);
    expect(result.type).toBe('NOTIFY');
  });

  it('waits for page load completion event', async () => {
    const execution = executeCommand(
      makeCommand('WAIT_FOR_PAGE_LOAD', {
        timeoutMs: 200
      })
    );

    setTimeout(() => {
      onUpdatedListener?.(7, { status: 'complete' });
    }, 10);

    const result = await execution;
    expect(result.ok).toBe(true);
    expect(result.type).toBe('WAIT_FOR_PAGE_LOAD');
  });

  it('returns timeout when page does not complete', async () => {
    const result = await executeCommand(
      makeCommand('WAIT_FOR_PAGE_LOAD', {
        timeoutMs: 20
      })
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain('Timed out');
  });
});
