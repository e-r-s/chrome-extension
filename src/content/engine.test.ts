// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runDomCommand } from './engine';
import type { RemoteCommand } from '../shared/types';

function command(type: RemoteCommand['type'], payload: Record<string, unknown> = {}): RemoteCommand {
  return {
    id: crypto.randomUUID(),
    type,
    payload
  };
}

describe('content/engine', () => {
  beforeEach(() => {
    document.documentElement.innerHTML = '<head></head><body></body>';
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('clicks an element by selector', async () => {
    document.body.innerHTML = '<button id="trigger">Run</button>';
    const button = document.getElementById('trigger') as HTMLButtonElement;
    const clickSpy = vi.fn();
    button.addEventListener('click', clickSpy);

    const result = await runDomCommand(command('CLICK', { selector: '#trigger' }));

    expect(result.ok).toBe(true);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('types into an input and dispatches events', async () => {
    document.body.innerHTML = '<input id="field" />';
    const input = document.getElementById('field') as HTMLInputElement;
    const inputSpy = vi.fn();
    const changeSpy = vi.fn();
    input.addEventListener('input', inputSpy);
    input.addEventListener('change', changeSpy);

    const result = await runDomCommand(command('TYPE', { selector: '#field', text: 'hello world' }));

    expect(result.ok).toBe(true);
    expect(input.value).toBe('hello world');
    expect(inputSpy).toHaveBeenCalledTimes(1);
    expect(changeSpy).toHaveBeenCalledTimes(1);
  });

  it('waits for an element to appear', async () => {
    setTimeout(() => {
      const node = document.createElement('div');
      node.id = 'late';
      document.body.appendChild(node);
    }, 10);

    const result = await runDomCommand(command('WAIT_FOR_ELEMENT', { selector: '#late', timeoutMs: 200 }));

    expect(result.ok).toBe(true);
  });

  it('waits for text change', async () => {
    document.body.innerHTML = '<div id="status">pending</div>';

    setTimeout(() => {
      const node = document.getElementById('status') as HTMLDivElement;
      node.textContent = 'done';
    }, 10);

    const result = await runDomCommand(
      command('WAIT_FOR_TEXT_CHANGE', { selector: '#status', timeoutMs: 200 })
    );

    expect(result.ok).toBe(true);
  });

  it('sets css and content', async () => {
    document.body.innerHTML = '<section id="target"></section>';

    const cssResult = await runDomCommand(
      command('SET_CSS', { styleId: 'test-style', css: '#target { color: red; }' })
    );
    const contentResult = await runDomCommand(
      command('SET_CONTENT', { selector: '#target', html: '<strong>hello</strong>' })
    );

    expect(cssResult.ok).toBe(true);
    expect(contentResult.ok).toBe(true);
    expect(document.getElementById('test-style')?.textContent).toContain('color: red');
    expect(document.querySelector('#target strong')?.textContent).toBe('hello');
  });

  it('gets and sets storage including cookies', async () => {
    await runDomCommand(command('SET_STORAGE', { target: 'localStorage', key: 'a', value: '1' }));
    await runDomCommand(command('SET_STORAGE', { target: 'sessionStorage', key: 'b', value: '2' }));
    await runDomCommand(command('SET_STORAGE', { target: 'cookie', key: 'c', value: '3' }));

    const result = await runDomCommand(command('GET_STORAGE'));

    expect(result.ok).toBe(true);
    const data = result.data as {
      localStorage: Record<string, string>;
      sessionStorage: Record<string, string>;
      cookies: string;
    };

    expect(data.localStorage.a).toBe('1');
    expect(data.sessionStorage.b).toBe('2');
    expect(data.cookies).toContain('c=3');
  });

  it('converts page html to markdown', async () => {
    document.body.innerHTML = '<h1>Title</h1><p>Paragraph</p>';

    const result = await runDomCommand(command('GET_PAGE_MARKDOWN'));

    expect(result.ok).toBe(true);
    const markdown = (result.data as { markdown: string }).markdown;
    expect(markdown).toContain('Title');
    expect(markdown).toContain('Paragraph');
  });

  it('runs inline javascript command', async () => {
    const result = await runDomCommand(command('RUN_JS', { code: 'return args[0] + args[1];', args: [2, 5] }));

    expect(result.ok).toBe(true);
    expect((result.data as { result: number }).result).toBe(7);
  });

  it('finds placeholder input, types text, and submits enter', async () => {
    document.body.innerHTML = '<form id=\"f\"><textarea placeholder=\"Ask anything\"></textarea></form>';
    const form = document.getElementById('f') as HTMLFormElement;
    const submitSpy = vi.fn((event: Event) => event.preventDefault());
    form.addEventListener('submit', submitSpy);

    const result = await runDomCommand(
      command('FIND_PLACEHOLDER_AND_TYPE_ENTER', { placeholder: 'Ask anything', text: 'test' })
    );

    expect(result.ok).toBe(true);
    expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('test');
    expect(submitSpy).toHaveBeenCalledTimes(1);
  });

  it('removes info text and creates right-side turn navigator', async () => {
    document.body.innerHTML = `
      <div>Check important info. See details here</div>
      <section data-turn=\"user\">Turn 1</section>
      <section data-turn=\"user\">Turn 2</section>
    `;

    const result = await runDomCommand(
      command('REMOVE_TEXT_AND_ADD_TURN_NAV', {
        containsText: 'Check important info. See',
        targetSelector: '[data-turn=\"user\"]',
        navId: 'test-turn-nav'
      })
    );

    expect(result.ok).toBe(true);
    expect(document.body.textContent).not.toContain('Check important info. See');
    const dots = document.querySelectorAll('#test-turn-nav .dot');
    expect(dots.length).toBe(2);
  });

  it('reads script sources and runtime snapshot', async () => {
    document.body.innerHTML =
      '<script>window.__inline = 1;</script><script src="https://example.com/app.js" type="module"></script>';

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      text: async () => 'console.log("remote");'
    } as Response);

    const sources = await runDomCommand(command('GET_PAGE_SOURCES', { includeSource: true, maxChars: 5000 }));
    const snapshot = await runDomCommand(command('GET_RUNTIME_SNAPSHOT', { maxKeys: 20 }));

    expect(sources.ok).toBe(true);
    expect(snapshot.ok).toBe(true);

    const sourceData = sources.data as {
      scripts: Array<{ kind: 'inline' | 'external'; src?: string; content?: string }>;
    };

    expect(sourceData.scripts.length).toBe(2);
    expect(sourceData.scripts[0].kind).toBe('inline');
    expect(sourceData.scripts[1].kind).toBe('external');
    expect(sourceData.scripts[1].content).toContain('console.log');
    expect(fetchSpy).toHaveBeenCalled();

    const snapshotData = snapshot.data as { windowKeys: string[] };
    expect(Array.isArray(snapshotData.windowKeys)).toBe(true);
    expect(snapshotData.windowKeys.length).toBeLessThanOrEqual(20);
  });

  it('finds text in page nodes', async () => {
    document.body.innerHTML = '<p>Alpha Beta</p><div>beta gamma</div>';

    const result = await runDomCommand(command('FIND_TEXT', { query: 'beta' }));

    expect(result.ok).toBe(true);
    const data = result.data as { count: number };
    expect(data.count).toBeGreaterThanOrEqual(2);
  });
});
