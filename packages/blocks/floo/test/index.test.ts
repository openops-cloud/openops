import { floo } from '../src/index';

describe('block declaration tests', () => {
  test('should return block with correct authentication', () => {
    expect(floo.auth).toMatchObject({
      type: 'CUSTOM_AUTH',
      required: true,
      authProviderKey: 'floo',
      authProviderDisplayName: 'Floo',
      authProviderLogoUrl: '/blocks/floo.png',
    });
  });

  test('should return block with correct number of actions', () => {
    expect(Object.keys(floo.actions()).length).toBe(5);
    expect(floo.actions()).toMatchObject({
      list_apps: { name: 'list_apps', requireAuth: true },
      deploy_app: { name: 'deploy_app', requireAuth: true },
      run_sandbox: { name: 'run_sandbox', requireAuth: true },
      get_usage: { name: 'get_usage', requireAuth: true },
      custom_api_call: { name: 'custom_api_call', requireAuth: true },
    });
  });

  test('should return block with correct display name', () => {
    expect(floo.displayName).toEqual('Floo');
  });

  test('should return block with correct categories', () => {
    expect(floo.categories).toContain('DEVOPS');
  });
});
