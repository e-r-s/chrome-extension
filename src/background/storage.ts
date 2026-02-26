import { defaultConfig, type ExtensionConfig } from '../shared/types';

const CONFIG_KEY = 'automationHubConfig';

export async function getConfig(): Promise<ExtensionConfig> {
  const result = await chrome.storage.local.get(CONFIG_KEY);
  const fromStorage = result[CONFIG_KEY] as Partial<ExtensionConfig> | undefined;
  return {
    ...defaultConfig,
    ...(fromStorage ?? {})
  };
}

export async function setConfig(config: ExtensionConfig): Promise<void> {
  await chrome.storage.local.set({ [CONFIG_KEY]: config });
}
