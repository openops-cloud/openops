import { createCustomApiCallAction } from '@openops/blocks-common';
import { createBlock } from '@openops/blocks-framework';
import { BlockCategory } from '@openops/shared';
import { deployAppAction } from './lib/actions/deploy-app-action';
import { getUsageAction } from './lib/actions/get-usage-action';
import { listAppsAction } from './lib/actions/list-apps-action';
import { runSandboxAction } from './lib/actions/run-sandbox-action';
import { flooAuth } from './lib/common/auth';

export const floo = createBlock({
  displayName: 'Floo',
  auth: flooAuth,
  minimumSupportedRelease: '0.20.0',
  logoUrl: '/blocks/floo.png',
  authors: [],
  categories: [BlockCategory.DEVOPS],
  actions: [
    listAppsAction,
    deployAppAction,
    runSandboxAction,
    getUsageAction,
    createCustomApiCallAction({
      baseUrl: (auth: any) => auth.apiUrl,
      auth: flooAuth,
      authMapping: async (context) => ({
        Authorization: `Bearer ${context.auth.apiKey}`,
      }),
    }),
  ],
  triggers: [],
});
