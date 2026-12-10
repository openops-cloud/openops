import { HttpMethod } from '@openops/blocks-common';
import { createAction } from '@openops/blocks-framework';
import { flooAuth, FlooAuth } from '../common/auth';
import { makeRequest } from '../common/make-request';

export const getUsageAction = createAction({
  name: 'get_usage',
  displayName: 'Get Usage',
  description: 'Get usage for the authenticated Floo account',
  auth: flooAuth,
  isWriteAction: false,
  props: {},
  async run(context) {
    const response = await makeRequest({
      auth: context.auth as FlooAuth,
      endpoint: '/usage',
      method: HttpMethod.GET,
    });

    return response;
  },
});
