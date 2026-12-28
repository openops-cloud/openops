import { HttpMethod } from '@openops/blocks-common';
import { createAction, Property } from '@openops/blocks-framework';
import { flooAuth, FlooAuth } from '../common/auth';
import { makeRequest } from '../common/make-request';

export const deployAppAction = createAction({
  name: 'deploy_app',
  displayName: 'Deploy App',
  description: 'Deploy an app on Floo',
  auth: flooAuth,
  isWriteAction: true,
  props: {
    appId: Property.ShortText({
      displayName: 'App ID',
      description: 'The ID of the Floo app to deploy',
      required: true,
    }),
  },
  async run(context) {
    const { appId } = context.propsValue;

    const response = await makeRequest({
      auth: context.auth as FlooAuth,
      endpoint: `/apps/${appId}/deploys`,
      method: HttpMethod.POST,
      body: {},
    });

    return response;
  },
});
