import { test as base, describe } from '@e2e-dev/web';
import { expect } from 'e2e';

const test = base.extend<{ deleteAfterTest: (workflowId: string) => void }>({
  deleteAfterTest: async ({ app, browser }, use) => {
    const workflowIds: string[] = [];
    await use((workflowId) => workflowIds.push(workflowId));

    const cookie = (await browser.cookies())
      .map(({ name, value }) => `${name}=${value}`)
      .join('; ');
    for (const workflowId of workflowIds) {
      const response = await fetch(
        `${app.baseUrl}/api/v1/flows/${workflowId}`,
        { method: 'DELETE', headers: { cookie } },
      );
      // 404: the test deleted the workflow itself.
      expect([204, 404]).toContain(response.status);
    }
  },
});

describe('workflow lifecycle', { session: 'admin', timeout: 300_000 }, () => {
  test('a user builds, tests, runs and deletes a workflow', async ({
    app,
    screen,
    browser,
    deleteAfterTest,
  }) => {
    const name = `e2e lifecycle ${new Date().toISOString()}`;

    await app.open('/flows');
    await screen.getByRole('button', 'New Workflow').tap();
    await expect(browser).toHaveURL(/\/flows\/[A-Za-z0-9_-]+/);
    deleteAfterTest(new URL(await browser.url()).pathname.split('/')[2]);

    await screen.getByRole('button', 'Untitled').tap();
    await screen.getByTestId('flow-details-panel-actions').first().tap();
    await screen.getByRole('menuitem', 'Rename').tap();
    await screen.getByPlaceholder('New Workflow Name').fill(name);
    await screen.getByRole('button', 'Confirm').tap();
    await expect(screen.getByText(name).first()).toBeVisible();

    await screen.getByTestId('rf__node-trigger').tap();
    await screen.getByText('Schedule', { exact: true }).first().tap();
    await screen.getByText('Every X Minutes', { exact: true }).first().tap();
    await screen.getByRole('tab', 'Test').tap();
    await screen.getByRole('button', /^Load Data/).tap();
    await expect(screen.getByText('Tested Successfully').first()).toBeVisible({
      timeout: 60_000,
    });

    // The test id is on the icon, but its parent takes the click.
    await browser
      .locator('div:has(> [data-testid="addBlockPlusIcon"])')
      .last()
      .tap();
    await screen.getByText('Code', { exact: true }).first().tap();
    await screen
      .getByText('Custom TypeScript Code', { exact: true })
      .first()
      .tap();
    await expect(
      screen.getByText('2. Custom TypeScript Code').first(),
    ).toBeVisible();

    await screen.getByRole('tab', 'Test').tap();
    await screen.getByRole('button', /^Test Step/).tap();
    await expect(screen.getByText('Tested Successfully').first()).toBeVisible({
      timeout: 60_000,
    });

    await screen.getByRole('button', /^Test Workflow/).tap();
    await expect(screen.getByText('Run Details').first()).toBeVisible({
      timeout: 60_000,
    });
    await expect(
      screen.getByText('Succeeded', { exact: true }).first(),
    ).toBeVisible({ timeout: 90_000 });

    await app.open('/runs');
    const run = screen
      .getByTestId('data-table-row')
      .filter({ hasText: name })
      .first();
    await expect(run).toContainText('Succeeded');

    await app.open('/flows');
    await screen.getByRole('searchbox', 'Workflow name').fill(name);
    // The filter redraws the table, which closes a menu that is already open.
    await expect(browser).toHaveURL(/[?&]name=/);
    const workflow = screen
      .getByTestId('data-table-row')
      .filter({ hasText: name });
    await workflow.getByTestId('flow-details-panel-actions').tap();
    await screen.getByRole('menuitem', 'Delete').tap();
    await screen.getByRole('button', 'Delete').last().tap();
    await expect(workflow).toHaveCount(0);
  });
});
