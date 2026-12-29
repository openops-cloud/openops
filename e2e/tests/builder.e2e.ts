import { describe } from '@e2e-dev/web';
import type { Screen } from 'e2e';
import { expect } from 'e2e';
import { chooseAction, getWorkflowId } from '../support/builder.ts';
import { test } from '../support/test.ts';

const menuLinks = ['Overview', 'Workflows', 'Runs', 'Connections', 'Tables'];

const expectMenuOpen = async (screen: Screen): Promise<void> => {
  for (const link of menuLinks) {
    await expect(screen.getByRole('link', link)).toBeVisible();
  }
};

describe('builder', { session: 'admin' }, () => {
  test('the main menu opens and closes', async ({
    app,
    screen,
    createWorkflow,
  }) => {
    await app.open(await createWorkflow());

    await expectMenuOpen(screen);

    await screen.getByRole('button', 'Close sidebar').tap();
    for (const link of menuLinks) {
      await expect(screen.getByRole('link', link)).toHaveCount(0);
    }

    await screen.getByRole('button', 'Open sidebar').tap();
    await expectMenuOpen(screen);
  });

  test('the Actions menu opens each side panel', async ({
    app,
    screen,
    createWorkflow,
  }) => {
    await app.open(await createWorkflow());

    await chooseAction(screen, 'Run Logs');
    await expect(screen.getByText('Recent Runs')).toBeVisible();
    await expect(screen.getByText('No runs found')).toBeVisible();

    await chooseAction(screen, 'Version History');
    await expect(screen.getByText('Recent Runs')).toHaveCount(0);
    await expect(screen.getByText('Version History')).toBeVisible();

    await chooseAction(screen, 'Tree view');
    await expect(screen.getByText('Version History')).toHaveCount(0);
    await expect(screen.getByText('Tree View')).toBeVisible();
  });

  test('a user imports a workflow from a file', async ({
    app,
    screen,
    browser,
    deleteAfterTest,
  }) => {
    await app.open('/flows');
    await screen.getByRole('button', 'Import Workflow').tap();
    await screen
      .getByTestId('importFlowFileInput')
      .setInputFiles('assets/nested-workflow.json');
    await screen.getByTestId('importFlowButton').tap();
    await screen.getByRole('button', 'Create workflow').tap();
    deleteAfterTest(await getWorkflowId(browser));

    await expect(
      screen.getByText('Loop on Items', { exact: false }).first(),
    ).toBeVisible();
  });
});
