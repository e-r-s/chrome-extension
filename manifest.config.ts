import { defineManifest } from '@crxjs/vite-plugin';

export default defineManifest({
  manifest_version: 3,
  name: 'Automation Hub (Safe Baseline)',
  version: '0.1.0',
  description:
    'Configurable extension for page automation, page analysis, and server-assisted workflows.',
  icons: {
    '128': 'icon-128.png'
  },
  action: {
    default_title: 'Automation Hub'
  },
  background: {
    service_worker: 'src/background/index.ts',
    type: 'module'
  },
  side_panel: {
    default_path: 'sidepanel.html'
  },
  permissions: [
    'storage',
    'tabs',
    'scripting',
    'notifications',
    'activeTab',
    'sidePanel',
    'webRequest'
  ],
  host_permissions: ['<all_urls>'],
  content_scripts: [
    {
      matches: ['<all_urls>'],
      js: ['src/content/index.ts'],
      run_at: 'document_idle'
    }
  ]
});
