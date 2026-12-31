const openOpsMock = {
  ...jest.requireActual('@openops/common'),
  getUseHostSessionProperty: jest.fn().mockReturnValue({
    type: 'DYNAMIC',
    required: true,
  }),
};

jest.mock('@openops/common', () => openOpsMock);

import { azure } from '../src/index';

describe('block declaration tests', () => {
  test('should return block with correct actions', () => {
    expect(Object.keys(azure.actions())).toHaveLength(5);
    expect(azure.actions()).toMatchObject({
      azure_cli: {
        name: 'azure_cli',
        requireAuth: true,
      },
      resource_graph_query: {
        name: 'resource_graph_query',
        requireAuth: true,
      },
      check_resource_safety: {
        name: 'check_resource_safety',
        requireAuth: true,
      },
      advisor: {
        name: 'advisor',
        requireAuth: true,
      },
      custom_azure_api_call: {
        name: 'custom_azure_api_call',
        requireAuth: true,
      },
    });
  });
});
