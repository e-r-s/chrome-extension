import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ActiveTabContext, ExtensionRuntimeMessage, RuntimeResponse } from '../shared/protocol';
import type { ChatResponse, CommandResult, CommandType, ExtensionConfig } from '../shared/types';
import { defaultConfig } from '../shared/types';

interface ChatItem {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: number;
}

interface ChatSession {
  id: string;
  name: string;
  createdAt: number;
  messages: ChatItem[];
}

interface UserJob {
  id: string;
  name: string;
  enabled: boolean;
  intervalMs: number;
  script: string;
  lastRunAt?: number;
  lastError?: string;
}

interface ComboScript {
  id: string;
  name: string;
  description?: string;
  script: string;
  createdAt: number;
  lastRunAt?: number;
  lastError?: string;
}

type TopTab = 'chat' | 'restructure' | 'combos' | 'jobs' | 'settings';
type InsightTab = 'markdown' | 'graph' | 'summary' | 'logic';

const CHAT_SESSIONS_KEY = 'automationHubChatSessions';
const CHAT_ACTIVE_KEY = 'automationHubActiveSession';
const JOBS_KEY = 'automationHubJobs';
const COMBOS_KEY = 'automationHubCombos';

const DEFAULT_JOB_SCRIPT = `async function condition(ctx) {
  return ctx.url.includes('example');
}

async function run(api, ctx) {
  const html = await api.command('GET_HTML');
  await api.notify('Job Triggered', 'Job executed on: ' + ctx.url);
  return html;
}`;

const BUILTIN_COMBOS: Array<{ fallbackName: string; script: string }> = [
  {
    fallbackName: 'Ask Anything: type test',
    script: `class Combo {
  static Name = 'Ask Anything: type test';
  static description = 'Find placeholder Ask anything, type test, press Enter.';

  async run(api, ctx) {
    await api.command('FIND_PLACEHOLDER_AND_TYPE_ENTER', {
      placeholder: 'Ask anything',
      text: 'test'
    });
  }
}`
  },
  {
    fallbackName: 'Remove Info + Turn Navigator',
    script: `class Combo {
  static Name = 'Remove Info + Turn Navigator';
  static description = 'Removes info banner and creates dot navigator for [data-turn="user"] nodes.';

  async run(api, ctx) {
    await api.command('REMOVE_TEXT_AND_ADD_TURN_NAV', {
      containsText: 'Check important info. See',
      targetSelector: '[data-turn="user"]',
      navId: 'automation-hub-turn-nav'
    });
  }
}`
  }
];

async function sendRuntimeMessage<T = unknown>(message: ExtensionRuntimeMessage): Promise<T> {
  const response = (await chrome.runtime.sendMessage(message)) as RuntimeResponse;
  if (!response.ok) {
    throw new Error(response.error);
  }
  return response.data as T;
}

function createDefaultSession(): ChatSession {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    name: `Session ${new Date(now).toLocaleTimeString()}`,
    createdAt: now,
    messages: []
  };
}

function createDefaultJob(): UserJob {
  return {
    id: crypto.randomUUID(),
    name: 'New Job',
    enabled: false,
    intervalMs: 5000,
    script: DEFAULT_JOB_SCRIPT,
    lastRunAt: undefined,
    lastError: ''
  };
}

function extractComboMetadata(
  script: string,
  fallbackName = 'Combo'
): { name: string; description: string } {
  const classNameMatch = script.match(/class\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
  const nameMatch = script.match(/(?:static\s+)?Name\s*=\s*["'`](.+?)["'`]/i);
  const descriptionMatch = script.match(/(?:static\s+)?description\s*=\s*["'`](.+?)["'`]/i);

  const name = (nameMatch?.[1] || classNameMatch?.[1] || fallbackName).trim();
  const description = (descriptionMatch?.[1] || '').trim();
  return { name, description };
}

function createBuiltinCombos(): ComboScript[] {
  return BUILTIN_COMBOS.map((combo) => {
    const metadata = extractComboMetadata(combo.script, combo.fallbackName);
    return {
      id: crypto.randomUUID(),
      name: metadata.name,
      description: metadata.description,
      script: combo.script,
      createdAt: Date.now(),
      lastRunAt: undefined,
      lastError: ''
    };
  });
}

function ensureBuiltinCombos(existing: ComboScript[]): ComboScript[] {
  const names = new Set(existing.map((combo) => combo.name));
  const missing = BUILTIN_COMBOS.map((combo) => {
    const metadata = extractComboMetadata(combo.script, combo.fallbackName);
    return {
      id: crypto.randomUUID(),
      name: metadata.name,
      description: metadata.description,
      script: combo.script,
      createdAt: Date.now(),
      lastRunAt: undefined,
      lastError: ''
    };
  }).filter((combo) => !names.has(combo.name));

  if (missing.length === 0) {
    return existing;
  }

  return [...missing, ...existing];
}

function resolveComboRuntime(script: string): {
  condition: ((ctx: ActiveTabContext) => boolean | Promise<boolean>) | null;
  run: (
    api: {
      command: (type: CommandType, payload?: Record<string, unknown>) => Promise<CommandResult>;
      notify: (title: string, message: string) => Promise<CommandResult>;
    },
    ctx: ActiveTabContext
  ) => unknown | Promise<unknown>;
  metaName: string;
  metaDescription: string;
} {
  const factory = new Function(`
${script}

const classCandidate =
  (typeof Combo !== 'undefined' && Combo) ||
  (typeof ComboScript !== 'undefined' && ComboScript) ||
  null;

const getCaseInsensitiveStatic = (target, propName) => {
  if (!target) return '';
  const key = Object.getOwnPropertyNames(target).find((item) => item.toLowerCase() === propName.toLowerCase());
  if (!key) return '';
  const value = target[key];
  return typeof value === 'string' ? value : '';
};

if (classCandidate) {
  const instance = new classCandidate();
  const runFn =
    (typeof instance.run === 'function' ? instance.run.bind(instance) :
      typeof classCandidate.run === 'function' ? classCandidate.run.bind(classCandidate) : null);
  const conditionFn =
    (typeof instance.condition === 'function' ? instance.condition.bind(instance) :
      typeof classCandidate.condition === 'function' ? classCandidate.condition.bind(classCandidate) : null);

  if (!runFn) {
    throw new Error('Combo class must provide run(api, ctx).');
  }

  return {
    condition: conditionFn,
    run: runFn,
    metaName: getCaseInsensitiveStatic(classCandidate, 'name') || String(instance.Name ?? ''),
    metaDescription: getCaseInsensitiveStatic(classCandidate, 'description') || String(instance.description ?? '')
  };
}

if (typeof run !== 'function') {
  throw new Error('Combo script must define run(api, ctx), or class Combo with run(api, ctx).');
}

return {
  condition: (typeof condition === 'function' ? condition : null),
  run,
  metaName: '',
  metaDescription: ''
};
`);

  return factory() as {
    condition: ((ctx: ActiveTabContext) => boolean | Promise<boolean>) | null;
    run: (
      api: {
        command: (type: CommandType, payload?: Record<string, unknown>) => Promise<CommandResult>;
        notify: (title: string, message: string) => Promise<CommandResult>;
      },
      ctx: ActiveTabContext
    ) => unknown | Promise<unknown>;
    metaName: string;
    metaDescription: string;
  };
}

function buildGraphFromMarkdown(markdown: string): string {
  const headers = markdown
    .split('\n')
    .filter((line) => line.startsWith('#'))
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .slice(0, 15);

  if (!headers.length) {
    return 'graph TD\n  A[No heading structure found]';
  }

  const nodes = headers
    .map((header, index) => {
      const id = `N${index}`;
      const safeLabel = header.replace(/"/g, '\\"') || `Section ${index + 1}`;
      return { id, label: safeLabel };
    })
    .map((entry) => `  ${entry.id}["${entry.label}"]`);

  const edges = headers.slice(1).map((_, index) => `  N${index} --> N${index + 1}`);

  return ['graph TD', ...nodes, ...edges].join('\n');
}

function summarizeMarkdown(markdown: string): string {
  const plain = markdown.replace(/[#>*`-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain) {
    return 'No text extracted from this page.';
  }
  const clipped = plain.slice(0, 900);
  return `Summary:\n${clipped}${plain.length > clipped.length ? '...' : ''}`;
}

function findLogicHints(markdown: string): string {
  const lines = markdown
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const hints: string[] = [];

  if (lines.length < 5) {
    hints.push('- Very little textual content was detected; page may be dynamic or media-heavy.');
  }

  const hasAlways = lines.some((line) => /\balways\b/i.test(line));
  const hasNever = lines.some((line) => /\bnever\b/i.test(line));
  if (hasAlways && hasNever) {
    hints.push('- Content uses absolute terms like "always" and "never"; validate claims for context.');
  }

  const duplicateLines = new Set<string>();
  const seen = new Set<string>();
  for (const line of lines) {
    const key = line.toLowerCase();
    if (seen.has(key)) {
      duplicateLines.add(line);
    }
    seen.add(key);
  }

  if (duplicateLines.size > 0) {
    hints.push(`- Repeated statements detected (${duplicateLines.size}). Check for redundancy.`);
  }

  if (!hints.length) {
    hints.push('- No obvious logic-pattern issues detected with lightweight heuristics.');
  }

  return ['Logic hints:', ...hints].join('\n');
}

export function App() {
  const [topTab, setTopTab] = useState<TopTab>('chat');
  const [isSessionMenuOpen, setIsSessionMenuOpen] = useState(true);
  const [config, setConfig] = useState<ExtensionConfig>(defaultConfig);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState('');
  const [context, setContext] = useState<ActiveTabContext | null>(null);

  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);

  const [insightTab, setInsightTab] = useState<InsightTab>('markdown');
  const [markdown, setMarkdown] = useState('Loading page markdown...');

  const [jobs, setJobs] = useState<UserJob[]>([]);
  const [selectedJobId, setSelectedJobId] = useState('');
  const runningJobsRef = useRef<Set<string>>(new Set());
  const [combos, setCombos] = useState<ComboScript[]>([]);
  const runningCombosRef = useRef<Set<string>>(new Set());
  const [runningComboIds, setRunningComboIds] = useState<string[]>([]);
  const [isComboModalOpen, setIsComboModalOpen] = useState(false);
  const hasInitializedRef = useRef(false);
  const contextRef = useRef<ActiveTabContext | null>(null);
  const refreshInFlightRef = useRef(false);
  const refreshQueuedRef = useRef(false);
  const lastRefreshAtRef = useRef(0);
  const lastMarkdownSourceKeyRef = useRef('');
  const mountedRef = useRef(true);

  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);

  const activeSession = useMemo(
    () => sessions.find((session) => session.id === activeSessionId) ?? null,
    [sessions, activeSessionId]
  );

  const selectedJob = useMemo(
    () => jobs.find((job) => job.id === selectedJobId) ?? null,
    [jobs, selectedJobId]
  );

  const graphText = useMemo(() => buildGraphFromMarkdown(markdown), [markdown]);
  const summaryText = useMemo(() => summarizeMarkdown(markdown), [markdown]);
  const logicText = useMemo(() => findLogicHints(markdown), [markdown]);

  useEffect(() => {
    contextRef.current = context;
  }, [context]);

  useEffect(() => {
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const setStatusTemporarily = (message: string) => {
    setStatus(message);
    window.setTimeout(() => setStatus(''), 3000);
  };

  const setContextIfChanged = useCallback((nextContext: ActiveTabContext) => {
    setContext((previous) => {
      if (
        previous &&
        previous.tabId === nextContext.tabId &&
        previous.url === nextContext.url &&
        previous.title === nextContext.title
      ) {
        return previous;
      }
      return nextContext;
    });
  }, []);

  const refreshContext = useCallback(async () => {
    const tabContext = await sendRuntimeMessage<ActiveTabContext>({ type: 'GET_ACTIVE_TAB_CONTEXT' });
    setContextIfChanged(tabContext);
    return tabContext;
  }, [setContextIfChanged]);

  const executeExtensionCommand = useCallback(
    async (type: CommandType, payload: Record<string, unknown> = {}, tabId?: number): Promise<CommandResult> => {
      let resolvedTabId = tabId;
      if (!resolvedTabId) {
        resolvedTabId = contextRef.current?.tabId ?? (await refreshContext()).tabId;
      }

      const commandResult = await sendRuntimeMessage<CommandResult>({
        type: 'EXECUTE_COMMAND',
        payload: {
          id: crypto.randomUUID(),
          type,
          tabId: resolvedTabId,
          payload
        }
      });
      return commandResult;
    },
    [refreshContext]
  );

  const refreshMarkdownForTab = useCallback(
    async (tab: ActiveTabContext) => {
      try {
        const result = await executeExtensionCommand('GET_PAGE_MARKDOWN', {}, tab.tabId);
        if (!mountedRef.current) {
          return;
        }
        const content = (result.data as { markdown?: string } | undefined)?.markdown;
        setMarkdown(content ? String(content) : 'Could not convert this page to markdown yet.');
      } catch (error) {
        if (!mountedRef.current) {
          return;
        }
        setMarkdown(`Failed to load markdown: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    },
    [executeExtensionCommand]
  );

  const refreshFromActiveTab = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && now - lastRefreshAtRef.current < 600) {
      return;
    }

    if (refreshInFlightRef.current) {
      refreshQueuedRef.current = true;
      return;
    }

    refreshInFlightRef.current = true;
    lastRefreshAtRef.current = now;

    try {
      const activeTab = await refreshContext();

      const sourceKey = `${activeTab.tabId}|${activeTab.url}`;
      if (!force && sourceKey === lastMarkdownSourceKeyRef.current) {
        return;
      }

      await refreshMarkdownForTab(activeTab);
      lastMarkdownSourceKeyRef.current = sourceKey;
    } catch (error) {
      if (mountedRef.current) {
        setStatusTemporarily(error instanceof Error ? error.message : 'Failed to refresh active tab');
      }
    } finally {
      refreshInFlightRef.current = false;
      if (refreshQueuedRef.current) {
        refreshQueuedRef.current = false;
        void refreshFromActiveTab(true);
      }
    }
  }, [refreshContext, refreshMarkdownForTab]);

  useEffect(() => {
    if (hasInitializedRef.current) {
      return;
    }
    hasInitializedRef.current = true;

    const load = async () => {
      try {
        const [loadedConfig, tabContext, chatData, automationData] = await Promise.all([
          sendRuntimeMessage<ExtensionConfig>({ type: 'GET_CONFIG' }),
          sendRuntimeMessage<ActiveTabContext>({ type: 'GET_ACTIVE_TAB_CONTEXT' }),
          chrome.storage.local.get([CHAT_SESSIONS_KEY, CHAT_ACTIVE_KEY]),
          chrome.storage.local.get([JOBS_KEY, COMBOS_KEY])
        ]);

        setConfig(loadedConfig);
        setContextIfChanged(tabContext);

        const storedSessions = (chatData[CHAT_SESSIONS_KEY] as ChatSession[] | undefined) ?? [];
        const storedActiveId = String(chatData[CHAT_ACTIVE_KEY] ?? '');

        if (storedSessions.length === 0) {
          const fallback = createDefaultSession();
          setSessions([fallback]);
          setActiveSessionId(fallback.id);
        } else {
          setSessions(storedSessions);
          setActiveSessionId(
            storedSessions.some((session) => session.id === storedActiveId) ? storedActiveId : storedSessions[0].id
          );
        }

        const storedJobs = (automationData[JOBS_KEY] as UserJob[] | undefined) ?? [];
        setJobs(storedJobs);
        setSelectedJobId(storedJobs[0]?.id ?? '');

        const storedCombos = (automationData[COMBOS_KEY] as ComboScript[] | undefined) ?? [];
        const combinedCombos = storedCombos.length === 0 ? createBuiltinCombos() : ensureBuiltinCombos(storedCombos);
        setCombos(combinedCombos);

        await refreshMarkdownForTab(tabContext);
        lastMarkdownSourceKeyRef.current = `${tabContext.tabId}|${tabContext.url}`;
      } catch (error) {
        setStatusTemporarily(error instanceof Error ? error.message : 'Initialization failed');
      }
    };

    void load();
  }, [refreshMarkdownForTab, setContextIfChanged]);

  useEffect(() => {
    let pendingTimer: number | null = null;
    const scheduleSync = (force = false) => {
      if (pendingTimer !== null) {
        window.clearTimeout(pendingTimer);
      }
      pendingTimer = window.setTimeout(() => {
        pendingTimer = null;
        void refreshFromActiveTab(force);
      }, 120);
    };

    const handleActivated = () => {
      scheduleSync(true);
    };

    const handleUpdated = async (tabId: number, info: { status?: string }) => {
      if (info.status !== 'complete') {
        return;
      }

      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (activeTab?.id === tabId) {
        scheduleSync(true);
      }
    };

    const handleFocus = () => {
      scheduleSync(false);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        scheduleSync(false);
      }
    };

    chrome.tabs.onActivated.addListener(handleActivated);
    chrome.tabs.onUpdated.addListener(handleUpdated);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      if (pendingTimer !== null) {
        window.clearTimeout(pendingTimer);
      }
      chrome.tabs.onActivated.removeListener(handleActivated);
      chrome.tabs.onUpdated.removeListener(handleUpdated);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [refreshFromActiveTab]);

  useEffect(() => {
    void chrome.storage.local.set({
      [CHAT_SESSIONS_KEY]: sessions,
      [CHAT_ACTIVE_KEY]: activeSessionId
    });
  }, [sessions, activeSessionId]);

  useEffect(() => {
    void chrome.storage.local.set({
      [JOBS_KEY]: jobs
    });
  }, [jobs]);

  useEffect(() => {
    void chrome.storage.local.set({
      [COMBOS_KEY]: combos
    });
  }, [combos]);

  useEffect(() => {
    const textarea = chatInputRef.current;
    if (!textarea) {
      return;
    }
    const minHeight = 72;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(220, Math.max(minHeight, textarea.scrollHeight))}px`;
  }, [chatInput]);

  const saveSettings = async () => {
    setIsSaving(true);
    try {
      await sendRuntimeMessage({ type: 'SET_CONFIG', payload: config });
      setStatusTemporarily('Settings saved.');
    } catch (error) {
      setStatusTemporarily(error instanceof Error ? error.message : 'Failed to save settings');
    } finally {
      setIsSaving(false);
    }
  };

  const createSession = () => {
    const session = createDefaultSession();
    setSessions((prev) => [session, ...prev]);
    setActiveSessionId(session.id);
  };

  const appendMessage = (sessionId: string, message: ChatItem) => {
    setSessions((prev) =>
      prev.map((session) =>
        session.id === sessionId ? { ...session, messages: [...session.messages, message] } : session
      )
    );
  };

  const sendChat = async () => {
    const prompt = chatInput.trim();
    if (!prompt || sendingChat) {
      return;
    }

    const sessionId = activeSessionId || sessions[0]?.id;
    if (!sessionId) {
      return;
    }

    setChatInput('');
    setSendingChat(true);

    appendMessage(sessionId, {
      id: crypto.randomUUID(),
      role: 'user',
      text: prompt,
      createdAt: Date.now()
    });

    try {
      const response = await sendRuntimeMessage<ChatResponse>({
        type: 'CHAT_REQUEST',
        payload: {
          prompt,
          context: markdown.slice(0, 4000),
          mode: 'chat'
        }
      });

      appendMessage(sessionId, {
        id: crypto.randomUUID(),
        role: 'assistant',
        text: response.text,
        createdAt: Date.now()
      });
    } catch (error) {
      appendMessage(sessionId, {
        id: crypto.randomUUID(),
        role: 'assistant',
        text: `Chat failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        createdAt: Date.now()
      });
    } finally {
      setSendingChat(false);
    }
  };

  const updateSelectedJob = (patch: Partial<UserJob>) => {
    if (!selectedJobId) {
      return;
    }

    setJobs((prev) => prev.map((job) => (job.id === selectedJobId ? { ...job, ...patch } : job)));
  };

  const runJob = useCallback(
    async (jobId: string, manual = false) => {
      const job = jobs.find((item) => item.id === jobId);
      if (!job) {
        return;
      }

      if (!manual && !job.enabled) {
        return;
      }

      if (runningJobsRef.current.has(jobId)) {
        return;
      }

      runningJobsRef.current.add(jobId);

      try {
        const currentContext = await sendRuntimeMessage<ActiveTabContext>({ type: 'GET_ACTIVE_TAB_CONTEXT' });
        setContext(currentContext);

        const scriptFactory = new Function(`
${job.script}

if (typeof condition !== 'function') {
  throw new Error('Job script must define a condition(ctx) function.');
}
if (typeof run !== 'function') {
  throw new Error('Job script must define a run(api, ctx) function.');
}

return { condition, run };
`);

        const script = scriptFactory() as {
          condition: (ctx: ActiveTabContext) => boolean | Promise<boolean>;
          run: (
            api: {
              command: (type: CommandType, payload?: Record<string, unknown>) => Promise<CommandResult>;
              notify: (title: string, message: string) => Promise<CommandResult>;
            },
            ctx: ActiveTabContext
          ) => unknown | Promise<unknown>;
        };

        const api = {
          command: async (type: CommandType, payload: Record<string, unknown> = {}) =>
            executeExtensionCommand(type, payload, currentContext.tabId),
          notify: async (title: string, message: string) =>
            executeExtensionCommand('NOTIFY', { title, message }, currentContext.tabId)
        };

        const shouldRun = manual ? true : await Promise.resolve(script.condition(currentContext));
        if (shouldRun) {
          await Promise.resolve(script.run(api, currentContext));
        }

        setJobs((prev) =>
          prev.map((item) =>
            item.id === jobId
              ? {
                  ...item,
                  lastRunAt: Date.now(),
                  lastError: ''
                }
              : item
          )
        );
      } catch (error) {
        setJobs((prev) =>
          prev.map((item) =>
            item.id === jobId
              ? {
                  ...item,
                  lastError: error instanceof Error ? error.message : 'Job failed'
                }
              : item
          )
        );
      } finally {
        runningJobsRef.current.delete(jobId);
      }
    },
    [executeExtensionCommand, jobs]
  );

  useEffect(() => {
    const intervals = jobs
      .filter((job) => job.enabled)
      .map((job) =>
        window.setInterval(() => {
          void runJob(job.id, false);
        }, Math.max(1000, job.intervalMs))
      );

    return () => {
      intervals.forEach((interval) => window.clearInterval(interval));
    };
  }, [jobs, runJob]);

  const createJob = () => {
    const job = createDefaultJob();
    setJobs((prev) => [job, ...prev]);
    setSelectedJobId(job.id);
  };

  const deleteSelectedJob = () => {
    if (!selectedJobId) {
      return;
    }

    setJobs((prev) => prev.filter((job) => job.id !== selectedJobId));
    setSelectedJobId((prev) => {
      const remaining = jobs.filter((job) => job.id !== prev);
      return remaining[0]?.id ?? '';
    });
  };

  const runCombo = useCallback(
    async (comboId: string) => {
      const combo = combos.find((item) => item.id === comboId);
      if (!combo || runningCombosRef.current.has(comboId)) {
        return;
      }

      runningCombosRef.current.add(comboId);
      setRunningComboIds((prev) => (prev.includes(comboId) ? prev : [...prev, comboId]));

      try {
        const currentContext = await sendRuntimeMessage<ActiveTabContext>({ type: 'GET_ACTIVE_TAB_CONTEXT' });
        setContextIfChanged(currentContext);
        const runtime = resolveComboRuntime(combo.script);

        const api = {
          command: async (type: CommandType, payload: Record<string, unknown> = {}) =>
            executeExtensionCommand(type, payload, currentContext.tabId),
          notify: async (title: string, message: string) =>
            executeExtensionCommand('NOTIFY', { title, message }, currentContext.tabId)
        };

        const shouldRun = runtime.condition
          ? await Promise.resolve(runtime.condition(currentContext))
          : true;

        if (shouldRun) {
          await Promise.resolve(runtime.run(api, currentContext));
        }

        setCombos((prev) =>
          prev.map((item) =>
            item.id === comboId
              ? {
                  ...item,
                  name: runtime.metaName || item.name,
                  description: runtime.metaDescription || item.description,
                  lastRunAt: Date.now(),
                  lastError: ''
                }
              : item
          )
        );
      } catch (error) {
        setCombos((prev) =>
          prev.map((item) =>
            item.id === comboId
              ? {
                  ...item,
                  lastError: error instanceof Error ? error.message : 'Combo failed'
                }
              : item
          )
        );
      } finally {
        runningCombosRef.current.delete(comboId);
        setRunningComboIds((prev) => prev.filter((id) => id !== comboId));
      }
    },
    [combos, executeExtensionCommand, setContextIfChanged]
  );

  const deleteCombo = (comboId: string) => {
    setCombos((prev) => prev.filter((combo) => combo.id !== comboId));
  };

  const importComboFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) {
      return;
    }

    const files = Array.from(fileList).filter((file) => file.name.toLowerCase().endsWith('.js'));
    if (files.length === 0) {
      setStatusTemporarily('Please upload one or more .js files.');
      return;
    }

    const imported: ComboScript[] = [];
    for (const file of files) {
      const script = await file.text();
      const normalizedName = file.name.replace(/\.js$/i, '');
      const metadata = extractComboMetadata(script, normalizedName || `Combo ${imported.length + 1}`);
      imported.push({
        id: crypto.randomUUID(),
        name: metadata.name,
        description: metadata.description,
        script,
        createdAt: Date.now(),
        lastRunAt: undefined,
        lastError: ''
      });
    }

    setCombos((prev) => [...imported, ...prev]);
    setStatusTemporarily(`Imported ${imported.length} combo file(s).`);
  };

  return (
    <div className="layout">
      <div className="topNavRow">
        <nav className="topTabs">
          <button type="button" className={topTab === 'chat' ? 'active' : ''} onClick={() => setTopTab('chat')}>
            AI Chat
          </button>
          <button
            type="button"
            className={topTab === 'restructure' ? 'active' : ''}
            onClick={() => setTopTab('restructure')}
          >
            Restructure Content
          </button>
          <button
            type="button"
            className={topTab === 'combos' ? 'active' : ''}
            onClick={() => setTopTab('combos')}
          >
            Combos
          </button>
          <button type="button" className={topTab === 'jobs' ? 'active' : ''} onClick={() => setTopTab('jobs')}>
            Jobs
          </button>
          <button
            type="button"
            className={topTab === 'settings' ? 'active' : ''}
            onClick={() => setTopTab('settings')}
          >
            Settings
          </button>
        </nav>
      </div>

      {topTab === 'chat' && (
        <section className={`chatLayout ${isSessionMenuOpen ? '' : 'collapsed'}`}>
          {isSessionMenuOpen && (
            <aside className="sessionMenu">
              <div className="sessionMenuHeader">
                <h2>Sessions</h2>
                <button type="button" onClick={createSession}>
                  New
                </button>
              </div>
              <div className="sessionList">
                {sessions.map((session) => (
                  <button
                    key={session.id}
                    type="button"
                    className={`sessionItem ${session.id === activeSessionId ? 'active' : ''}`}
                    onClick={() => setActiveSessionId(session.id)}
                  >
                    <span>{session.name}</span>
                    <small>{session.messages.length} msgs</small>
                  </button>
                ))}
              </div>
            </aside>
          )}

          <div className="chatMain">
            <div className="chatHeader">
              <button
                type="button"
                className={`chatSessionToggle ${isSessionMenuOpen ? 'active' : ''}`}
                onClick={() => setIsSessionMenuOpen((prev) => !prev)}
                title="Toggle session panel"
                aria-label="Toggle session panel"
              >
                <span />
                <span />
                <span />
              </button>
              <p className="chatSessionTitle">{activeSession?.name || 'Session'}</p>
            </div>

            <div className="messageList">
              {activeSession?.messages.length ? (
                activeSession.messages.map((message) => (
                  <div key={message.id} className={`message ${message.role}`}>
                    <div className="messageBubble">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.text}</ReactMarkdown>
                    </div>
                  </div>
                ))
              ) : (
                <p className="muted">Start a conversation about the active webpage content.</p>
              )}
            </div>
            <div className="composer">
              <textarea
                ref={chatInputRef}
                value={chatInput}
                onChange={(event) => setChatInput(event.target.value)}
                placeholder="Ask AI about this page..."
                rows={2}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void sendChat();
                  }
                }}
              />
              <button type="button" onClick={() => void sendChat()} disabled={sendingChat || !chatInput.trim()}>
                {sendingChat ? 'Sending...' : 'Send'}
              </button>
            </div>
          </div>
        </section>
      )}

      {topTab === 'restructure' && (
        <section className="panel">
          <div className="panelHeader">
            <h2>Restructure Content</h2>
            <button type="button" onClick={() => void refreshFromActiveTab()}>
              Reload
            </button>
          </div>
          <div className="tabs">
            <button
              type="button"
              className={insightTab === 'markdown' ? 'active' : ''}
              onClick={() => setInsightTab('markdown')}
            >
              Markdown
            </button>
            <button
              type="button"
              className={insightTab === 'graph' ? 'active' : ''}
              onClick={() => setInsightTab('graph')}
            >
              Graph (Flow/Mindmap)
            </button>
            <button
              type="button"
              className={insightTab === 'summary' ? 'active' : ''}
              onClick={() => setInsightTab('summary')}
            >
              Summarized
            </button>
            <button
              type="button"
              className={insightTab === 'logic' ? 'active' : ''}
              onClick={() => setInsightTab('logic')}
            >
              Mistakes / Logic
            </button>
          </div>

          {insightTab === 'markdown' && <pre className="viewer">{markdown}</pre>}
          {insightTab === 'graph' && <pre className="viewer">{graphText}</pre>}
          {insightTab === 'summary' && <pre className="viewer">{summaryText}</pre>}
          {insightTab === 'logic' && <pre className="viewer">{logicText}</pre>}
        </section>
      )}

      {topTab === 'combos' && (
        <section className="panel">
          <div className="panelHeader">
            <h2>Combos</h2>
            <button type="button" onClick={() => setIsComboModalOpen(true)}>
              Edit Combos
            </button>
          </div>
          <div className="comboGrid">
            {combos.length === 0 && <p className="muted">No combos available. Add one from Edit Combos.</p>}
            {combos.map((combo) => {
              const isRunning = runningComboIds.includes(combo.id);
              return (
                <button
                  key={combo.id}
                  type="button"
                  className="sessionItem quickComboButton comboRunButton"
                  onClick={() => void runCombo(combo.id)}
                  disabled={isRunning}
                  title={combo.description || combo.name}
                >
                  <span>{combo.name}</span>
                  <small>{isRunning ? 'Running...' : combo.description || 'Click to run'}</small>
                </button>
              );
            })}
          </div>
          {combos.some((combo) => combo.lastError) && (
            <div className="comboErrorList">
              {combos
                .filter((combo) => combo.lastError)
                .map((combo) => (
                  <p key={combo.id} className="error">
                    {combo.name}: {combo.lastError}
                  </p>
                ))}
            </div>
          )}
        </section>
      )}

      {topTab === 'jobs' && (
        <section className="jobsLayout">
          <aside className="jobListPanel">
            <div className="sessionMenuHeader">
              <h2>Jobs</h2>
              <button type="button" onClick={createJob}>
                New
              </button>
            </div>
            <div className="sessionList">
              {jobs.map((job) => (
                <button
                  key={job.id}
                  type="button"
                  className={`sessionItem ${job.id === selectedJobId ? 'active' : ''}`}
                  onClick={() => setSelectedJobId(job.id)}
                >
                  <span>{job.name}</span>
                  <small>{job.enabled ? 'enabled' : 'disabled'}</small>
                </button>
              ))}
            </div>
          </aside>

          <div className="jobEditorPanel">
            {!selectedJob ? (
              <p className="muted">Create or select a job to edit scripts.</p>
            ) : (
              <>
                <label>
                  Job name
                  <input
                    value={selectedJob.name}
                    onChange={(event) => updateSelectedJob({ name: event.target.value })}
                  />
                </label>

                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selectedJob.enabled}
                    onChange={(event) => updateSelectedJob({ enabled: event.target.checked })}
                  />
                  Enabled
                </label>

                <label>
                  Interval (ms)
                  <input
                    type="number"
                    value={selectedJob.intervalMs}
                    onChange={(event) => updateSelectedJob({ intervalMs: Number(event.target.value) })}
                  />
                </label>

                <label>
                  Script (`condition` + `run`)
                  <textarea
                    className="jobScript"
                    value={selectedJob.script}
                    onChange={(event) => updateSelectedJob({ script: event.target.value })}
                  />
                </label>

                <div className="jobActions">
                  <button type="button" onClick={() => void runJob(selectedJob.id, true)}>
                    Run Once
                  </button>
                  <button type="button" className="danger" onClick={deleteSelectedJob}>
                    Delete
                  </button>
                </div>

                <p className="muted">
                  Last run: {selectedJob.lastRunAt ? new Date(selectedJob.lastRunAt).toLocaleString() : 'never'}
                </p>
                {selectedJob.lastError && <p className="error">{selectedJob.lastError}</p>}
              </>
            )}
          </div>
        </section>
      )}

      {topTab === 'settings' && (
        <section className="panel">
          <h2>Extension Settings</h2>

          <label>
            Transport
            <select
              value={config.transport}
              onChange={(event) =>
                setConfig((prev) => ({ ...prev, transport: event.target.value as ExtensionConfig['transport'] }))
              }
            >
              <option value="websocket">WebSocket</option>
              <option value="http">HTTP</option>
            </select>
          </label>

          <label>
            Server URL
            <input
              value={config.serverUrl}
              onChange={(event) => setConfig((prev) => ({ ...prev, serverUrl: event.target.value }))}
              placeholder="ws://localhost:8787"
            />
          </label>

          <label>
            Poll interval (ms)
            <input
              type="number"
              value={config.pollIntervalMs}
              onChange={(event) => setConfig((prev) => ({ ...prev, pollIntervalMs: Number(event.target.value) }))}
            />
          </label>

          <label>
            Bearer token
            <input
              value={config.authToken ?? ''}
              onChange={(event) => setConfig((prev) => ({ ...prev, authToken: event.target.value }))}
              placeholder="optional"
            />
          </label>

          <label className="checkbox">
            <input
              type="checkbox"
              checked={config.collectVisitedPageData}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  collectVisitedPageData: event.target.checked
                }))
              }
            />
            Collect visited-page metadata events
          </label>

          <label className="checkbox">
            <input
              type="checkbox"
              checked={config.collectNetworkEvents}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  collectNetworkEvents: event.target.checked
                }))
              }
            />
            Collect passive network metadata events
          </label>

          <label className="checkbox">
            <input
              type="checkbox"
              checked={config.allowRemoteCodeExecution}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  allowRemoteCodeExecution: event.target.checked
                }))
              }
            />
            Allow remote `RUN_JS` command execution
          </label>

          <button type="button" onClick={saveSettings} disabled={isSaving}>
            {isSaving ? 'Saving...' : 'Save settings'}
          </button>

          <p className="muted">Active page: {context?.title || 'No active tab'}</p>
          <p className="muted">{context?.url}</p>
          {status && <p className="status">{status}</p>}
        </section>
      )}

      {isComboModalOpen && (
        <div className="modalBackdrop" role="presentation" onClick={() => setIsComboModalOpen(false)}>
          <div className="modalContent" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
            <div className="panelHeader">
              <h2>Edit Combos</h2>
              <button type="button" onClick={() => setIsComboModalOpen(false)}>
                Close
              </button>
            </div>

            <label>
              Upload `.js` combo files
              <input
                type="file"
                accept=".js,text/javascript,application/javascript"
                multiple
                onChange={(event) => {
                  void importComboFiles(event.target.files);
                  event.currentTarget.value = '';
                }}
              />
            </label>

            <div className="modalComboList">
              {combos.map((combo) => (
                <div key={combo.id} className="modalComboItem">
                  <div>
                    <strong>{combo.name}</strong>
                    <p className="muted">{combo.description || 'No description'}</p>
                  </div>
                  <button type="button" className="danger" onClick={() => deleteCombo(combo.id)}>
                    Delete
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
