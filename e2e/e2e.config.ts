import { web } from '@e2e-dev/web';
import type { E2EConfig } from 'e2e';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

process.env.E2E_TELEMETRY_DISABLED ??= '1';

const rootEnvFile = new URL('../.env', import.meta.url);
const rootEnv = existsSync(rootEnvFile)
  ? parseEnv(readFileSync(rootEnvFile, 'utf8'))
  : {};

const appUrl =
  process.env.APPLICATION_URL ||
  rootEnv.OPS_FRONTEND_URL ||
  'http://localhost:4200';

// The tests create and delete workflows, so a shared environment needs an explicit opt-in.
const isLocal = ['localhost', '127.0.0.1'].includes(new URL(appUrl).hostname);
if (!isLocal && process.env.E2E_ALLOW_REMOTE !== '1') {
  throw new Error(
    `The e2e tests change data, so they run only on localhost. Set E2E_ALLOW_REMOTE=1 to run them on ${appUrl}.`,
  );
}

// The root .env has the local admin's password, which must not go to another host.
const localEnv = isLocal ? rootEnv : {};
const username =
  process.env.APPLICATION_EMAIL || localEnv.OPS_OPENOPS_ADMIN_EMAIL;
const password =
  process.env.APPLICATION_PASSWORD || localEnv.OPS_OPENOPS_ADMIN_PASSWORD;
if (!username || !password) {
  throw new Error(
    `Set APPLICATION_EMAIL and APPLICATION_PASSWORD to sign in to ${appUrl}.`,
  );
}

export default {
  projectId: 'openops',
  tests: ['tests/**/*.e2e.ts'],
  targets: [
    {
      name: 'chromium',
      engine: web({ viewport: { width: 1440, height: 900 } }),
      app: { url: appUrl, environment: 'test', identity: 'openops-web' },
    },
  ],
  credentials: { admin: { username, password } },
  // On a busy computer the app fails to start the process that tests a step.
  workers: process.env.CI ? 1 : 2,
  timeout: 180_000,
  actionTimeout: 20_000,
  assertionTimeout: 20_000,
  trace: 'retain-on-failure',
  video: 'retain-on-failure',
  reporters: ['list', 'junit', 'markdown'],
} satisfies E2EConfig;
