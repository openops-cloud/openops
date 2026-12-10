import { HttpMethod } from '@openops/blocks-common';
import { createAction } from '@openops/blocks-framework';
import { flooAuth, FlooAuth } from '../common/auth';
import { makeRequest } from '../common/make-request';

export const listAppsAction = createAction({
  name: 'list_apps',
  displayName: 'List Apps',
  description: 'List the apps in the authenticated Floo account',
  auth: flooAuth,
  isWriteAction: false,
  props: {},
  async run(context) {
    const response = await makeRequest({
      auth: context.auth as FlooAuth,
      endpoint: '/apps',
      method: HttpMethod.GET,
    });

    return response;
  },
});
