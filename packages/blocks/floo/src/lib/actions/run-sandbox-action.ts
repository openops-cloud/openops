import { HttpMethod } from '@openops/blocks-common';
import { createAction, Property } from '@openops/blocks-framework';
import { flooAuth, FlooAuth } from '../common/auth';
import { makeRequest } from '../common/make-request';

export const runSandboxAction = createAction({
  name: 'run_sandbox',
  displayName: 'Run Sandbox',
  description: 'Run code in an isolated Floo sandbox',
  auth: flooAuth,
  isWriteAction: true,
  props: {
    code: Property.LongText({
      displayName: 'Code',
      description: 'The code to run in the sandbox',
      required: true,
    }),
    language: Property.StaticDropdown({
      displayName: 'Language',
      description: 'The language of the code to run',
      required: false,
      options: {
        options: [
          { label: 'Python', value: 'python' },
          { label: 'JavaScript', value: 'javascript' },
        ],
      },
      defaultValue: 'python',
    }),
  },
  async run(context) {
    const { code, language } = context.propsValue;

    const response = await makeRequest({
      auth: context.auth as FlooAuth,
      endpoint: '/sandboxes',
      method: HttpMethod.POST,
      body: { code, language },
    });

    return response;
  },
});
