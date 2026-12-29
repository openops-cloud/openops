import { test as base } from '@e2e-dev/web';
import { expect } from 'e2e';

export type Api = (path: string, init?: RequestInit) => Promise<Response>;

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const readJson = async <T>(request: Promise<Response>): Promise<T> => {
  const response = await request;
  expect(response.ok).toBe(true);
  return (await response.json()) as T;
};

export const test = base
  .extend<{ api: Api }>({
    api: async ({ app, browser }, use) => {
      await use(async (path, init) => {
        const cookies = await browser.cookies();
        const headers = new Headers(init?.headers);
        headers.set(
          'cookie',
          cookies.map(({ name, value }) => `${name}=${value}`).join('; '),
        );
        return fetch(`${app.baseUrl}/api/v1${path}`, { ...init, headers });
      });
    },
  })
  .extend<{ deleteAfterTest: (workflowId: string) => void }>({
    deleteAfterTest: async ({ api }, use) => {
      const workflowIds: string[] = [];
      await use((workflowId) => workflowIds.push(workflowId));

      for (const workflowId of workflowIds) {
        const response = await api(`/flows/${workflowId}`, {
          method: 'DELETE',
        });
        // 404: the test deleted the workflow itself.
        expect([204, 404]).toContain(response.status);
      }
    },
  })
  .extend<{ createWorkflow: (trigger?: unknown) => Promise<string> }>({
    createWorkflow: async ({ api, deleteAfterTest }, use) => {
      await use(async (trigger) => {
        const displayName = `e2e workflow ${new Date().toISOString()}`;
        const { id } = await readJson<{ id: string }>(
          api('/flows', jsonBody('POST', { displayName })),
        );
        deleteAfterTest(id);
        if (trigger) {
          await readJson(
            api(
              `/flows/${id}`,
              jsonBody('POST', {
                type: 'IMPORT_FLOW',
                request: { displayName, trigger, connections: [] },
              }),
            ),
          );
        }
        return `/flows/${id}?viewOnly=false`;
      });
    },
  })
  .extend<{ createTable: (rows: string[][]) => Promise<string> }>({
    createTable: async ({ api, browser }, use) => {
      const tableIds: number[] = [];

      const callTables = async (
        path: string,
        init: RequestInit = {},
      ): Promise<Response> => {
        const flags = await readJson<{ OPENOPS_TABLES_PUBLIC_URL: string }>(
          api('/flags'),
        );
        const tablesApi = `${flags.OPENOPS_TABLES_PUBLIC_URL}/openops-tables/api`;
        const cookies = await browser.cookies();
        const { access_token } = await readJson<{ access_token: string }>(
          fetch(
            `${tablesApi}/user/token-refresh/`,
            jsonBody('POST', {
              refresh_token: cookies.find(({ name }) => name === 'jwt_token')
                ?.value,
            }),
          ),
        );
        const headers = new Headers(init.headers);
        headers.set('authorization', `JWT ${access_token}`);
        return fetch(`${tablesApi}${path}`, { ...init, headers });
      };

      await use(async (rows) => {
        const databases = await readJson<{ id: number; name: string }[]>(
          callTables('/applications/'),
        );
        const database = databases.find(
          ({ name }) => name === 'OpenOps Dataset',
        );
        const name = `e2e table ${new Date().toISOString()}`;
        const { id } = await readJson<{ id: number }>(
          callTables(
            `/database/tables/database/${database?.id}/`,
            jsonBody('POST', { name, data: rows, first_row_header: true }),
          ),
        );
        tableIds.push(id);
        return name;
      });

      for (const id of tableIds) {
        const response = await callTables(`/database/tables/${id}/`, {
          method: 'DELETE',
        });
        expect(response.status).toBe(204);
      }
    },
  });
