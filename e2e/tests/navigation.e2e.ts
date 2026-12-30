import type { Browser } from '@e2e-dev/web';
import { describe, test } from '@e2e-dev/web';
import type { Screen } from 'e2e';
import { expect } from 'e2e';

type SidebarPage = {
  link: string;
  path: string;
  title: string;
  heading: string;
  listApi?: string;
  expectLoaded: (screen: Screen, browser: Browser) => Promise<void>;
};

const toUrlPattern = (baseUrl: string, path: string): RegExp =>
  new RegExp(`^${RegExp.escape(new URL(path, baseUrl).href)}([?#].*)?$`);

// A new installation has no data, so an empty table is also a loaded table.
const expectTableLoaded = async (screen: Screen): Promise<void> => {
  await expect(
    screen
      .getByTestId('data-table-row')
      .or(screen.getByText('No results.'))
      .first(),
  ).toBeVisible();
};

const sidebarPages: SidebarPage[] = [
  {
    link: 'Overview',
    path: '/',
    title: 'Home',
    heading: 'Overview',
    // A user who never created a workflow sees templates in place of statistics.
    expectLoaded: async (screen) => {
      await expect(
        screen
          .getByText('Total runs')
          .or(screen.getByRole('heading', 'Explore our templates'))
          .first(),
      ).toBeVisible();
    },
  },
  {
    link: 'Workflows',
    path: '/flows',
    title: 'Workflows',
    heading: 'Workflows',
    listApi: '/api/v1/flows?',
    expectLoaded: async (screen) => {
      await expect(screen.getByRole('columnheader', 'Name')).toBeVisible();
      await expectTableLoaded(screen);
    },
  },
  {
    link: 'Runs',
    path: '/runs',
    title: 'Runs',
    heading: 'Workflow Runs',
    listApi: '/api/v1/flow-runs?',
    expectLoaded: async (screen) => {
      await expect(screen.getByRole('columnheader', 'Status')).toBeVisible();
      await expectTableLoaded(screen);
    },
  },
  {
    link: 'Connections',
    path: '/connections',
    title: 'Connections',
    heading: 'Connections',
    listApi: '/api/v1/app-connections?',
    expectLoaded: async (screen) => {
      await expect(screen.getByRole('button', 'New Connection')).toBeVisible();
      await expectTableLoaded(screen);
    },
  },
  {
    link: 'Tables',
    path: '/tables',
    title: 'Tables',
    heading: 'Tables',
    expectLoaded: async (_screen, browser) => {
      const tables = browser.frameLocator('iframe[title="Tables"]');
      await expect(tables.getByRole('link', 'All tables')).toBeVisible();
      await expect(tables.getByText('OpenOps Dataset').first()).toBeVisible();
    },
  },
];

describe('navigation', { session: 'admin', tags: ['smoke'] }, () => {
  for (const page of sidebarPages) {
    const { link, path, title, heading, listApi, expectLoaded } = page;
    test(`the ${link} link opens ${path} and loads its content`, async ({
      app,
      screen,
      browser,
    }) => {
      await app.open('/settings/general');
      const openPage = (): Promise<void> =>
        screen.getByRole('link', link).first().tap();

      if (listApi) {
        // The app shows an empty table when the request fails.
        const [response] = await Promise.all([
          browser.waitForResponse(new RegExp(RegExp.escape(listApi))),
          openPage(),
        ]);
        expect(response.status).toBe(200);
      } else {
        await openPage();
      }

      await expect(browser).toHaveURL(toUrlPattern(app.baseUrl, path));
      await expect(browser).toHaveTitle(new RegExp(`^${title} \\|`));
      await expect(
        screen.getByRole('heading', heading, { level: 1 }),
      ).toBeVisible();
      await expectLoaded(screen, browser);
    });
  }

  test('an unknown path goes back to the home page', async ({
    app,
    screen,
    browser,
  }) => {
    await app.open('/this-page-does-not-exist');

    await expect(browser).toHaveURL(toUrlPattern(app.baseUrl, '/'));
    await expect(
      screen.getByRole('heading', 'Overview', { level: 1 }),
    ).toBeVisible();
  });

  test('the settings link opens the General tab', async ({
    app,
    screen,
    browser,
  }) => {
    await app.open('/');
    await browser.locator('a[href="/settings"]').tap();

    await expect(browser).toHaveURL(
      toUrlPattern(app.baseUrl, '/settings/general'),
    );
    await expect(browser).toHaveTitle(/^General \|/);
    await expect(
      screen.getByRole('heading', 'Settings', { level: 1 }),
    ).toBeVisible();
    await expect(screen.getByRole('heading', 'General')).toBeVisible();
  });
});
