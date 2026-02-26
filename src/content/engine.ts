import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import type { ContentCommandResponse, RemoteCommand } from '../shared/types';

const turndown = new TurndownService();
turndown.use(gfm);

function toElement(selector: string): Element | null {
  return document.querySelector(selector);
}

function isHidden(element: Element): boolean {
  const htmlElement = element as HTMLElement;
  const style = window.getComputedStyle(htmlElement);
  return style.display === 'none' || style.visibility === 'hidden' || htmlElement.offsetParent === null;
}

function storageToObject(storage: Storage): Record<string, string> {
  const output: Record<string, string> = {};
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!key) {
      continue;
    }
    output[key] = storage.getItem(key) ?? '';
  }
  return output;
}

function truncate(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  return {
    text: text.slice(0, maxChars),
    truncated: true
  };
}

function waitFor(
  condition: () => boolean,
  timeoutMs: number,
  intervalMs = 100
): Promise<{ completed: boolean }> {
  return new Promise((resolve) => {
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (condition()) {
        window.clearInterval(timer);
        resolve({ completed: true });
        return;
      }

      if (Date.now() - started > timeoutMs) {
        window.clearInterval(timer);
        resolve({ completed: false });
      }
    }, intervalMs);
  });
}

function dispatchEnter(target: HTMLElement): void {
  const keyboardInit: KeyboardEventInit = {
    bubbles: true,
    cancelable: true,
    key: 'Enter',
    code: 'Enter'
  };

  target.dispatchEvent(new KeyboardEvent('keydown', keyboardInit));
  target.dispatchEvent(new KeyboardEvent('keypress', keyboardInit));
  target.dispatchEvent(new KeyboardEvent('keyup', keyboardInit));
}

function ensureFocusable(target: HTMLElement): void {
  const naturallyFocusable =
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLButtonElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLAnchorElement;

  if (!naturallyFocusable && target.tabIndex < 0) {
    target.tabIndex = -1;
  }
}

function addTurnNavigator(
  navId: string,
  styleId: string,
  targets: HTMLElement[]
): { count: number; created: boolean } {
  const existing = document.getElementById(navId);
  if (existing) {
    existing.remove();
  }

  let styleTag = document.getElementById(styleId) as HTMLStyleElement | null;
  if (!styleTag) {
    styleTag = document.createElement('style');
    styleTag.id = styleId;
    document.head.appendChild(styleTag);
  }

  styleTag.textContent = `
#${navId} {
  position: fixed;
  top: 50%;
  right: 14px;
  transform: translateY(-50%);
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 2147483647;
  padding: 8px 6px;
  background: rgba(15, 18, 29, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.2);
  backdrop-filter: blur(4px);
}
#${navId} .dot {
  width: 12px;
  height: 12px;
  border: 1px solid #d0d8f0;
  background: #39496f;
  cursor: pointer;
  padding: 0;
  line-height: 0;
}
#${navId} .dot.active {
  background: #78a8ff;
}
`;

  if (targets.length === 0) {
    return { count: 0, created: false };
  }

  const nav = document.createElement('div');
  nav.id = navId;

  const dots: HTMLButtonElement[] = [];

  targets.forEach((target, index) => {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = `dot ${index === 0 ? 'active' : ''}`.trim();
    dot.title = `Go to item ${index + 1}`;
    dot.addEventListener('click', () => {
      dots.forEach((item) => item.classList.remove('active'));
      dot.classList.add('active');
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      ensureFocusable(target);
      target.focus({ preventScroll: true });
    });

    dots.push(dot);
    nav.appendChild(dot);
  });

  document.body.appendChild(nav);
  return { count: targets.length, created: true };
}

async function readPageSources(
  includeSource: boolean,
  maxChars: number
): Promise<
  Array<{
    index: number;
    kind: 'inline' | 'external';
    src?: string;
    type: string;
    module: boolean;
    loaded: boolean;
    content?: string;
    truncated?: boolean;
    error?: string;
  }>
> {
  const scripts = Array.from(document.querySelectorAll('script'));
  const results: Array<{
    index: number;
    kind: 'inline' | 'external';
    src?: string;
    type: string;
    module: boolean;
    loaded: boolean;
    content?: string;
    truncated?: boolean;
    error?: string;
  }> = [];

  let remainingChars = Math.max(10000, maxChars);

  for (const [index, script] of scripts.entries()) {
    const scriptType = script.getAttribute('type') ?? '';
    const isModule = scriptType === 'module';

    if (!script.src) {
      const inlineContent = script.textContent ?? '';
      const clipped = truncate(inlineContent, remainingChars);
      remainingChars = Math.max(0, remainingChars - clipped.text.length);
      results.push({
        index,
        kind: 'inline',
        type: scriptType,
        module: isModule,
        loaded: true,
        content: clipped.text,
        truncated: clipped.truncated
      });
      continue;
    }

    const entry: {
      index: number;
      kind: 'inline' | 'external';
      src?: string;
      type: string;
      module: boolean;
      loaded: boolean;
      content?: string;
      truncated?: boolean;
      error?: string;
    } = {
      index,
      kind: 'external',
      src: script.src,
      type: scriptType,
      module: isModule,
      loaded: true
    };

    if (includeSource && remainingChars > 0) {
      try {
        const response = await fetch(script.src, { credentials: 'include' });
        if (!response.ok) {
          entry.loaded = false;
          entry.error = `HTTP ${response.status}`;
        } else {
          const sourceText = await response.text();
          const clipped = truncate(sourceText, remainingChars);
          remainingChars = Math.max(0, remainingChars - clipped.text.length);
          entry.content = clipped.text;
          entry.truncated = clipped.truncated;
        }
      } catch (error) {
        entry.loaded = false;
        entry.error = error instanceof Error ? error.message : 'Failed to fetch script source';
      }
    }

    results.push(entry);
  }

  return results;
}

function collectResourceScripts(): Array<{ name: string; initiatorType: string; duration: number }> {
  if (!('performance' in window) || typeof performance.getEntriesByType !== 'function') {
    return [];
  }

  const entries = performance.getEntriesByType('resource');
  const scriptEntries = entries.filter((entry) => {
    const resource = entry as PerformanceResourceTiming;
    const fromScript = resource.initiatorType === 'script';
    const isScriptUrl = /\.(m?js)(\?|#|$)/i.test(resource.name);
    return fromScript || isScriptUrl;
  });

  return scriptEntries.slice(0, 500).map((entry) => {
    const resource = entry as PerformanceResourceTiming;
    return {
      name: resource.name,
      initiatorType: resource.initiatorType,
      duration: resource.duration
    };
  });
}

function getRuntimeSnapshot(maxKeys: number): Record<string, unknown> {
  const perf = performance as Performance & {
    memory?: {
      jsHeapSizeLimit?: number;
      totalJSHeapSize?: number;
      usedJSHeapSize?: number;
    };
  };

  return {
    title: document.title,
    url: window.location.href,
    cookie: document.cookie,
    localStorage: storageToObject(localStorage),
    sessionStorage: storageToObject(sessionStorage),
    windowKeys: Object.getOwnPropertyNames(window).slice(0, Math.max(1, maxKeys)),
    performanceMemory: perf.memory ?? null
  };
}

export async function runDomCommand(command: RemoteCommand): Promise<ContentCommandResponse> {
  const payload = command.payload ?? {};

  if (command.type === 'CLICK') {
    const selector = String(payload.selector ?? '');
    const element = toElement(selector) as HTMLElement | null;
    if (!element) {
      return { ok: false, error: `Element not found: ${selector}` };
    }
    element.click();
    return { ok: true, data: { selector } };
  }

  if (command.type === 'TYPE') {
    const selector = String(payload.selector ?? '');
    const text = String(payload.text ?? '');
    const element = toElement(selector) as HTMLInputElement | HTMLTextAreaElement | null;
    if (!element) {
      return { ok: false, error: `Input not found: ${selector}` };
    }
    element.focus();
    element.value = text;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, data: { selector, typed: text.length } };
  }

  if (command.type === 'GET_HTML') {
    return { ok: true, data: { html: document.documentElement.outerHTML } };
  }

  if (command.type === 'FIND_PLACEHOLDER_AND_TYPE_ENTER') {
    const placeholderNeedle = String(payload.placeholder ?? 'Ask anything').trim().toLowerCase();
    const text = String(payload.text ?? 'test');

    const candidates = Array.from(
      document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        'input[placeholder], textarea[placeholder]'
      )
    );

    const target = candidates.find((element) =>
      (element.placeholder ?? '').toLowerCase().includes(placeholderNeedle)
    );

    if (!target) {
      return {
        ok: false,
        error: `No input/textarea found with placeholder containing "${placeholderNeedle}"`
      };
    }

    target.click();
    target.focus();
    target.value = text;
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
    dispatchEnter(target);

    if (target.form && typeof target.form.requestSubmit === 'function') {
      target.form.requestSubmit();
    }

    return {
      ok: true,
      data: {
        placeholder: target.placeholder,
        typed: text.length
      }
    };
  }

  if (command.type === 'REMOVE_TEXT_AND_ADD_TURN_NAV') {
    const containsText = String(payload.containsText ?? ' Check important info. See').trim().toLowerCase();
    const targetSelector = String(payload.targetSelector ?? '[data-turn="user"]');
    const navId = String(payload.navId ?? 'automation-hub-turn-nav');
    const styleId = String(payload.styleId ?? `${navId}-style`);

    const bodyElements = Array.from(document.querySelectorAll<HTMLElement>('body *'));
    const removable = bodyElements.find((element) => {
      const text = element.textContent?.trim().toLowerCase() ?? '';
      return Boolean(text && text.includes(containsText));
    });

    if (removable) {
      removable.remove();
    }

    const targets = Array.from(document.querySelectorAll(targetSelector)).filter(
      (element): element is HTMLElement => element instanceof HTMLElement
    );

    const navResult = addTurnNavigator(navId, styleId, targets);

    return {
      ok: true,
      data: {
        removed: Boolean(removable),
        targetSelector,
        turns: targets.length,
        navigatorCreated: navResult.created
      }
    };
  }

  if (command.type === 'RUN_JS') {
    const code = String(payload.code ?? '');
    const args = Array.isArray(payload.args) ? payload.args : [];

    if (!code.trim()) {
      return { ok: false, error: 'code is required' };
    }

    try {
      const fn = new Function('args', code) as (args: unknown[]) => unknown;
      const result = await Promise.resolve(fn(args));
      return {
        ok: true,
        data: { result }
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'RUN_JS execution failed'
      };
    }
  }

  if (command.type === 'FIND_TEXT') {
    const query = String(payload.query ?? '').trim();
    if (!query) {
      return { ok: false, error: 'query is required' };
    }

    const normalized = query.toLowerCase();
    const matches: Array<{ selector: string; text: string }> = [];
    const elements = Array.from(document.querySelectorAll('body *'));

    for (const element of elements) {
      const text = element.textContent?.trim();
      if (!text || text.length > 400) {
        continue;
      }
      if (text.toLowerCase().includes(normalized)) {
        matches.push({
          selector: element.tagName.toLowerCase(),
          text
        });
      }
      if (matches.length >= 50) {
        break;
      }
    }

    return {
      ok: true,
      data: {
        count: matches.length,
        matches
      }
    };
  }

  if (command.type === 'WAIT_FOR_ELEMENT') {
    const selector = String(payload.selector ?? '');
    const timeoutMs = Number(payload.timeoutMs ?? 15000);
    const result = await waitFor(() => Boolean(toElement(selector)), timeoutMs);
    return result.completed
      ? { ok: true, data: { selector, completed: true } }
      : { ok: false, error: `Timeout waiting for ${selector}` };
  }

  if (command.type === 'WAIT_FOR_TEXT_CHANGE') {
    const selector = String(payload.selector ?? '');
    const timeoutMs = Number(payload.timeoutMs ?? 15000);
    const target = toElement(selector);
    if (!target) {
      return { ok: false, error: `Element not found: ${selector}` };
    }

    const initial = target.textContent ?? '';
    const result = await waitFor(() => (toElement(selector)?.textContent ?? '') !== initial, timeoutMs);
    return result.completed
      ? { ok: true, data: { selector, completed: true } }
      : { ok: false, error: `Timeout waiting for text change: ${selector}` };
  }

  if (command.type === 'WAIT_FOR_ELEMENT_CHANGE') {
    const selector = String(payload.selector ?? '');
    const timeoutMs = Number(payload.timeoutMs ?? 15000);
    const attribute = String(payload.attribute ?? 'innerHTML');
    const target = toElement(selector);
    if (!target) {
      return { ok: false, error: `Element not found: ${selector}` };
    }

    const initial =
      attribute === 'innerHTML'
        ? (target as HTMLElement).innerHTML
        : target.getAttribute(attribute) ?? '';

    const result = await waitFor(() => {
      const current = toElement(selector);
      if (!current) {
        return false;
      }
      const value =
        attribute === 'innerHTML'
          ? (current as HTMLElement).innerHTML
          : current.getAttribute(attribute) ?? '';
      return value !== initial;
    }, timeoutMs);

    return result.completed
      ? { ok: true, data: { selector, attribute, completed: true } }
      : { ok: false, error: `Timeout waiting for element change: ${selector}` };
  }

  if (command.type === 'WAIT_FOR_IMAGE_LOAD') {
    const selector = String(payload.selector ?? 'img');
    const timeoutMs = Number(payload.timeoutMs ?? 15000);

    const result = await waitFor(() => {
      const image = toElement(selector) as HTMLImageElement | null;
      return Boolean(image && image.complete && image.naturalWidth > 0);
    }, timeoutMs);

    return result.completed
      ? { ok: true, data: { selector, completed: true } }
      : { ok: false, error: `Timeout waiting for image load: ${selector}` };
  }

  if (command.type === 'WAIT_FOR_ELEMENT_GONE') {
    const selector = String(payload.selector ?? '');
    const timeoutMs = Number(payload.timeoutMs ?? 15000);

    const result = await waitFor(() => {
      const element = toElement(selector);
      return !element || isHidden(element);
    }, timeoutMs);

    return result.completed
      ? { ok: true, data: { selector, completed: true } }
      : { ok: false, error: `Timeout waiting for element to disappear/hidden: ${selector}` };
  }

  if (command.type === 'SET_CSS') {
    const css = String(payload.css ?? '');
    const styleId = String(payload.styleId ?? 'automation-hub-style');

    let styleTag = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleTag) {
      styleTag = document.createElement('style');
      styleTag.id = styleId;
      document.head.appendChild(styleTag);
    }
    styleTag.textContent = css;

    return { ok: true, data: { styleId } };
  }

  if (command.type === 'SET_CONTENT') {
    const selector = String(payload.selector ?? 'body');
    const html = String(payload.html ?? '');
    const mode = String(payload.mode ?? 'html');

    const element = toElement(selector) as HTMLElement | null;
    if (!element) {
      return { ok: false, error: `Element not found: ${selector}` };
    }

    if (mode === 'text') {
      element.textContent = html;
    } else {
      element.innerHTML = html;
    }

    return { ok: true, data: { selector, mode } };
  }

  if (command.type === 'GET_PAGE_MARKDOWN') {
    const clonedDocument = document.cloneNode(true) as Document;
    const reader = new Readability(clonedDocument);
    const article = reader.parse();

    const articleHtml = article?.content?.trim();
    const htmlToConvert = articleHtml || document.documentElement.outerHTML;
    const markdown = turndown.turndown(htmlToConvert);

    return {
      ok: true,
      data: {
        markdown,
        title: article?.title ?? document.title,
        excerpt: article?.excerpt ?? ''
      }
    };
  }

  if (command.type === 'GET_STORAGE') {
    return {
      ok: true,
      data: {
        localStorage: storageToObject(localStorage),
        sessionStorage: storageToObject(sessionStorage),
        cookies: document.cookie
      }
    };
  }

  if (command.type === 'SET_STORAGE') {
    const target = String(payload.target ?? 'localStorage');
    const key = String(payload.key ?? '');
    const value = String(payload.value ?? '');

    if (!key) {
      return { ok: false, error: 'key is required' };
    }

    if (target === 'sessionStorage') {
      sessionStorage.setItem(key, value);
      return { ok: true, data: { target, key } };
    }

    if (target === 'cookie') {
      document.cookie = `${encodeURIComponent(key)}=${encodeURIComponent(value)}; path=/`;
      return { ok: true, data: { target: 'cookie', key } };
    }

    localStorage.setItem(key, value);
    return { ok: true, data: { target: 'localStorage', key } };
  }

  if (command.type === 'GET_PAGE_SOURCES') {
    const includeSource = Boolean(payload.includeSource ?? true);
    const maxChars = Number(payload.maxChars ?? 300000);
    const scripts = await readPageSources(includeSource, maxChars);
    const resources = collectResourceScripts();

    return {
      ok: true,
      data: {
        scripts,
        resources
      }
    };
  }

  if (command.type === 'GET_RUNTIME_SNAPSHOT') {
    const maxKeys = Number(payload.maxKeys ?? 250);
    return {
      ok: true,
      data: getRuntimeSnapshot(maxKeys)
    };
  }

  return {
    ok: false,
    error: `Unsupported content command: ${command.type}`
  };
}
