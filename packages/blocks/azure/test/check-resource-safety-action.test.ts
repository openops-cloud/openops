const makeHttpRequestMock = jest.fn();
const authenticateUserWithAzureMock = jest.fn();

const openOpsMock = {
  ...jest.requireActual('@openops/common'),
  getUseHostSessionProperty: jest.fn().mockReturnValue({
    type: 'DYNAMIC',
    required: true,
  }),
  makeHttpRequest: makeHttpRequestMock,
  authenticateUserWithAzure: authenticateUserWithAzureMock,
};

jest.mock('@openops/common', () => openOpsMock);

const azureCliMock = {
  runCommand: jest.fn(),
};

jest.mock('../src/lib/azure-cli', () => azureCliMock);

import {
  checkResourceSafetyAction,
  ResourceSafetyCheckResult,
} from '../src/lib/actions/check-resource-safety-action';

const auth = {
  clientId: 'some-client-id',
  clientSecret: 'some-client-secret',
  tenantId: 'some-tenant-id',
};

const SUB_ID = '/subscriptions/sub-1';
const RG_ID = `${SUB_ID}/resourceGroups/rg-prod`;
const VM_ID = `${RG_ID}/providers/Microsoft.Compute/virtualMachines/vm-1`;
const VNET_ID = `${RG_ID}/providers/Microsoft.Network/virtualNetworks/vnet-core`;
const SUBNET_ID = `${VNET_ID}/subnets/snet-app`;
const VAULT_ID = `${RG_ID}/providers/Microsoft.RecoveryServices/vaults/rsv-backup`;
const SQL_SERVER_ID = `${RG_ID}/providers/Microsoft.Sql/servers/sql-prod`;
const SQL_DB_ID = `${SQL_SERVER_ID}/databases/db-orders`;

describe('checkResourceSafetyAction', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    authenticateUserWithAzureMock.mockResolvedValue({
      access_token: 'mock-access-token',
    });
  });

  test('returns safe and normalizes trailing slashes when no locks exist', async () => {
    makeHttpRequestMock.mockResolvedValue({ value: [] });

    const result = (await checkResourceSafetyAction.run(
      createContext({
        useHostSession: { useHostSessionCheckbox: false },
        resourceId: `${VM_ID}/`,
      }),
    )) as ResourceSafetyCheckResult;

    expect(result).toEqual({
      resourceId: VM_ID,
      safe: true,
      locks: [],
      failoverGroups: [],
      reasons: [],
    });
    expect(makeHttpRequestMock).toHaveBeenCalledTimes(1);
    expect(makeHttpRequestMock).toHaveBeenCalledWith(
      'GET',
      `https://management.azure.com${VM_ID}/providers/Microsoft.Authorization/locks?api-version=2020-05-01`,
      expect.objectContaining({
        Authorization: 'Bearer mock-access-token',
      }),
    );
  });

  test('flags inherited parent VNet locks for a subnet and deduplicates lock IDs', async () => {
    const vnetLock = {
      id: `${VNET_ID}/providers/Microsoft.Authorization/locks/keep-vnet`,
      name: 'keep-vnet',
      properties: { level: 'CanNotDelete', notes: 'Core hub network' },
    };

    makeHttpRequestMock.mockImplementation((_method: string, url: string) => {
      if (url.includes(`${SUBNET_ID}/providers/`)) {
        return Promise.resolve({
          value: [
            vnetLock,
            { ...vnetLock, id: vnetLock.id.toUpperCase() },
            {
              id: `${SUBNET_ID}/providers/Microsoft.Authorization/locks/ignored`,
              name: 'ignored',
              properties: { level: 'NotSpecified' },
            },
            {
              id: `${VNET_ID}/subnets/snet-other/providers/Microsoft.Authorization/locks/sibling-lock`,
              name: 'sibling-lock',
              properties: { level: 'CanNotDelete' },
            },
            {
              id: `${SUBNET_ID}2/providers/Microsoft.Authorization/locks/prefix-collision`,
              name: 'prefix-collision',
              properties: { level: 'ReadOnly' },
            },
          ],
        });
      }
      return Promise.resolve({ value: [] });
    });

    const result = (await checkResourceSafetyAction.run(
      createContext({
        useHostSession: { useHostSessionCheckbox: false },
        resourceId: SUBNET_ID,
      }),
    )) as ResourceSafetyCheckResult;

    expect(result.safe).toBe(false);
    expect(result.locks).toEqual([
      {
        id: vnetLock.id,
        name: 'keep-vnet',
        level: 'CanNotDelete',
        scope: VNET_ID,
        notes: 'Core hub network',
      },
    ]);
    expect(result.reasons).toEqual([
      `Lock "keep-vnet" (CanNotDelete) at ${VNET_ID}`,
    ]);
  });

  test('flags child resource locks when checking a parent resource group or VNet', async () => {
    const childLock = {
      id: `${SUBNET_ID}/providers/Microsoft.Authorization/locks/child-lock`,
      name: 'child-lock',
      properties: { level: 'CanNotDelete' },
    };

    makeHttpRequestMock.mockImplementation((_method: string, url: string) =>
      Promise.resolve({
        value: url.includes(`${VNET_ID}/providers/`) ? [childLock] : [],
      }),
    );

    const result = (await checkResourceSafetyAction.run(
      createContext({
        useHostSession: { useHostSessionCheckbox: false },
        resourceId: VNET_ID,
      }),
    )) as ResourceSafetyCheckResult;

    expect(result.safe).toBe(false);
    expect(result.locks).toEqual([
      {
        id: childLock.id,
        name: 'child-lock',
        level: 'CanNotDelete',
        scope: SUBNET_ID,
      },
    ]);
  });

  test('flags ReadOnly locks on Recovery Services vaults', async () => {
    const vaultLock = {
      id: `${VAULT_ID}/providers/Microsoft.Authorization/locks/protect-backups`,
      name: 'protect-backups',
      properties: { level: 'ReadOnly' },
    };

    makeHttpRequestMock.mockImplementation((_method: string, url: string) =>
      Promise.resolve({ value: url.includes(VAULT_ID) ? [vaultLock] : [] }),
    );

    const result = (await checkResourceSafetyAction.run(
      createContext({
        useHostSession: { useHostSessionCheckbox: false },
        resourceId: VAULT_ID,
      }),
    )) as ResourceSafetyCheckResult;

    expect(result.safe).toBe(false);
    expect(result.locks[0]).toMatchObject({
      name: 'protect-backups',
      level: 'ReadOnly',
      scope: VAULT_ID,
    });
  });

  test('flags SQL databases belonging to a failover group (case-insensitive)', async () => {
    makeHttpRequestMock.mockImplementation((_method: string, url: string) => {
      if (url.includes('/failoverGroups?')) {
        return Promise.resolve({
          value: [
            {
              id: `${SQL_SERVER_ID}/failoverGroups/fg-prod`,
              name: 'fg-prod',
              properties: {
                replicationRole: 'Primary',
                replicationState: 'CATCH_UP',
                databases: [SQL_DB_ID.toUpperCase()],
              },
            },
            {
              id: `${SQL_SERVER_ID}/failoverGroups/fg-other`,
              name: 'fg-other',
              properties: {
                replicationRole: 'Secondary',
                databases: [`${SQL_SERVER_ID}/databases/other-db`],
              },
            },
          ],
        });
      }
      return Promise.resolve({ value: [] });
    });

    const result = (await checkResourceSafetyAction.run(
      createContext({
        useHostSession: { useHostSessionCheckbox: false },
        resourceId: SQL_DB_ID,
      }),
    )) as ResourceSafetyCheckResult;

    expect(result.safe).toBe(false);
    expect(result.failoverGroups).toEqual([
      {
        id: `${SQL_SERVER_ID}/failoverGroups/fg-prod`,
        name: 'fg-prod',
        replicationRole: 'Primary',
        replicationState: 'CATCH_UP',
      },
    ]);
    expect(result.reasons).toEqual([
      'SQL failover group "fg-prod" (Primary) protects this resource',
    ]);
  });

  test('reports SQL database as safe when no failover group includes it', async () => {
    makeHttpRequestMock.mockImplementation((_method: string, url: string) => {
      if (url.includes('/failoverGroups?')) {
        return Promise.resolve({
          value: [
            {
              id: `${SQL_SERVER_ID}/failoverGroups/fg-other`,
              name: 'fg-other',
              properties: {
                databases: [`${SQL_SERVER_ID}/databases/other-db`],
              },
            },
          ],
        });
      }
      return Promise.resolve({ value: [] });
    });

    const result = (await checkResourceSafetyAction.run(
      createContext({
        useHostSession: { useHostSessionCheckbox: false },
        resourceId: SQL_DB_ID,
      }),
    )) as ResourceSafetyCheckResult;

    expect(result.safe).toBe(true);
    expect(result.failoverGroups).toEqual([]);
  });

  test('follows nextLink pagination and reports failover groups on a SQL server', async () => {
    const nextUrl = `https://management.azure.com${SQL_SERVER_ID}/failoverGroups?api-version=2023-08-01&$skiptoken=page2`;
    makeHttpRequestMock.mockImplementation((_method: string, url: string) => {
      if (url === nextUrl) {
        return Promise.resolve({
          value: [
            {
              id: `${SQL_SERVER_ID}/failoverGroups/fg-page2`,
              name: 'fg-page2',
              properties: { replicationRole: 'Secondary' },
            },
          ],
        });
      }
      if (url.includes('/failoverGroups?')) {
        return Promise.resolve({
          value: [],
          nextLink: nextUrl,
        });
      }
      return Promise.resolve({ value: [] });
    });

    const result = (await checkResourceSafetyAction.run(
      createContext({
        useHostSession: { useHostSessionCheckbox: false },
        resourceId: SQL_SERVER_ID,
      }),
    )) as ResourceSafetyCheckResult;

    expect(result.safe).toBe(false);
    expect(result.failoverGroups).toEqual([
      {
        id: `${SQL_SERVER_ID}/failoverGroups/fg-page2`,
        name: 'fg-page2',
        replicationRole: 'Secondary',
      },
    ]);
  });

  test('rejects unexpected pagination origins to avoid forwarding bearer tokens', async () => {
    makeHttpRequestMock.mockResolvedValueOnce({
      value: [],
      nextLink: 'https://evil.example.com/steal-token',
    });

    await expect(
      checkResourceSafetyAction.run(
        createContext({
          useHostSession: { useHostSessionCheckbox: false },
          resourceId: SUB_ID,
        }),
      ),
    ).rejects.toThrow('Unexpected Azure pagination link');
  });

  test('uses host session credentials when enabled', async () => {
    azureCliMock.runCommand.mockResolvedValue(
      JSON.stringify({ accessToken: 'host-token' }),
    );
    makeHttpRequestMock.mockResolvedValue({ value: [] });

    await checkResourceSafetyAction.run(
      createContext({
        useHostSession: { useHostSessionCheckbox: true },
        resourceId: RG_ID,
      }),
    );

    expect(azureCliMock.runCommand).toHaveBeenCalled();
    expect(makeHttpRequestMock).toHaveBeenCalledWith(
      'GET',
      expect.any(String),
      expect.objectContaining({
        Authorization: 'Bearer host-token',
      }),
    );
  });

  test.each([
    '',
    '/resourceGroups/rg-prod',
    `${SUB_ID}/../other`,
    `${SUB_ID}?api-version=1`,
    'https://management.azure.com/subscriptions/sub-1',
    `${RG_ID}/providers/Microsoft.Compute/virtualMachines`,
  ])('rejects invalid resource ID: %j', async (invalidId) => {
    await expect(
      checkResourceSafetyAction.run(
        createContext({
          useHostSession: { useHostSessionCheckbox: false },
          resourceId: invalidId,
        }),
      ),
    ).rejects.toThrow('Invalid Azure resource ID');
    expect(makeHttpRequestMock).not.toHaveBeenCalled();
  });

  test('fails closed when Azure API returns an error', async () => {
    makeHttpRequestMock.mockRejectedValue(
      new Error('AuthorizationFailed: missing lock read permission'),
    );

    await expect(
      checkResourceSafetyAction.run(
        createContext({
          useHostSession: { useHostSessionCheckbox: false },
          resourceId: VM_ID,
        }),
      ),
    ).rejects.toThrow('AuthorizationFailed');
  });
});

function createContext(propsValue: Record<string, unknown>) {
  return {
    ...jest.requireActual('@openops/blocks-framework'),
    auth,
    propsValue,
  };
}
