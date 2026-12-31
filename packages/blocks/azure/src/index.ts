import { createBlock } from '@openops/blocks-framework';
import { azureAuth } from '@openops/common';
import { BlockCategory } from '@openops/shared';
import { advisorAction } from './lib/actions/azure-advisor-action';
import { azureCliAction } from './lib/actions/azure-cli-action';
import { azureResourceGraphAction } from './lib/actions/azure-resource-graph-action';
import { checkResourceSafetyAction } from './lib/actions/check-resource-safety-action';
import { customAzureApiCallAction } from './lib/actions/custom-azure-api-action';

export const azure = createBlock({
  displayName: 'Azure',
  auth: azureAuth,
  minimumSupportedRelease: '0.20.0',
  logoUrl: '/blocks/azure.svg',
  authors: [],
  categories: [BlockCategory.CLOUD],
  actions: [
    azureCliAction,
    advisorAction,
    azureResourceGraphAction,
    checkResourceSafetyAction,
    customAzureApiCallAction,
  ],
  triggers: [],
});
