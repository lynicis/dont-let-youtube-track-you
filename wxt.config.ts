import { defineConfig } from 'wxt';
import { getPolarApiOrigin } from './supabase/functions/_shared/polar-license-client';

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    envPrefix: ['SUPABASE_', 'POLAR_PUBLIC_'],
  }),
  manifest: ({ browser }) => ({
    name: '__MSG_extName__',
    description: '__MSG_extDescription__',
    default_locale: 'en',
    permissions: [
      'storage',
      'unlimitedStorage',
      'alarms',
      // offscreen API is Chrome-only; Firefox/Safari don't have or need it
      ...(browser === 'firefox' ? [] : ['offscreen']),
    ],
    host_permissions: [
      'https://*.supabase.co/*',
      ...(process.env.POLAR_PUBLIC_ORGANIZATION_ID
        ? [`${getPolarApiOrigin(process.env.POLAR_PUBLIC_ENVIRONMENT)}/*`]
        : []),
    ],
    content_security_policy: {
      extension_pages:
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    // Firefox MV3 requires background.scripts (not service_worker).
    // WXT handles this automatically based on target browser.
    // browser_specific_settings is only relevant for Firefox (Gecko)
    ...(browser === 'firefox'
      ? {
        browser_specific_settings: {
          gecko: {
            id: 'dont-let-youtube-track-you@lynicis',
            strict_min_version: '140.0',
            data_collection_permissions: {
              required: ['browsingActivity'],
              optional: ['technicalAndInteraction'],
            },
          },
        },
      }
      : {}),
  }),
});
