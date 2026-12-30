import { describe } from '@e2e-dev/web';
import type { Locator, Screen } from 'e2e';
import { expect } from 'e2e';
import nestedWorkflow from '../assets/nested-workflow.json' with { type: 'json' };
import { chooseAction } from '../support/builder.ts';
import { test } from '../support/test.ts';

const topLevelStep = 'Top level block';
const selectedStep = 'Block in condition true branch';
const nestedSteps = [
  'Block in loop',
  'Block in split 1 branch',
  'Block in split 2 branch',
  'Block in split 3 branch',
  'Block in condition false branch',
  selectedStep,
];

const treeItem = (screen: Screen, name: string): Locator =>
  screen.getByRole('treeitem', name);

const expectSteps = async (
  screen: Screen,
  { visible, hidden }: { visible: string[]; hidden: string[] },
): Promise<void> => {
  for (const step of visible) {
    await expect(treeItem(screen, step)).toBeVisible();
  }
  for (const step of hidden) {
    await expect(treeItem(screen, step)).toHaveCount(0);
  }
};

const allOpen = { visible: [topLevelStep, ...nestedSteps], hidden: [] };
const allClosed = { visible: [topLevelStep], hidden: nestedSteps };

describe('tree view', { session: 'admin' }, () => {
  test.beforeEach(async ({ app, screen, createWorkflow }) => {
    await app.open(await createWorkflow(nestedWorkflow.template.trigger));
    await chooseAction(screen, 'Tree view');
    await expect(screen.getByText('Tree View')).toBeVisible();
  });

  test('one button opens and closes all items', async ({ screen }) => {
    await expectSteps(screen, allClosed);

    await screen.getByTestId('toggleAllTreeViewItemsButton').tap();
    await expectSteps(screen, allOpen);

    await screen.getByTestId('toggleAllTreeViewItemsButton').tap();
    await expectSteps(screen, allClosed);
  });

  test('a step selected on the canvas opens only its own branch', async ({
    screen,
  }) => {
    await screen.getByText(`5. ${selectedStep}`).tap();

    await expectSteps(screen, {
      visible: [topLevelStep, selectedStep],
      hidden: [
        'Block in condition false branch',
        'Block in split 2 branch',
        'Block in split 3 branch',
      ],
    });
  });

  test('the open items stay open when another panel replaces the tree', async ({
    screen,
  }) => {
    await screen.getByTestId('toggleAllTreeViewItemsButton').tap();
    await expectSteps(screen, allOpen);

    await chooseAction(screen, 'Version History');
    await expect(screen.getByText('Version History')).toBeVisible();
    await expect(screen.getByRole('treeitem')).toHaveCount(0);

    await chooseAction(screen, 'Tree view');
    await expectSteps(screen, allOpen);
  });

  test('the open items stay open when their parent closes', async ({
    screen,
  }) => {
    await screen.getByTestId('toggleAllTreeViewItemsButton').tap();
    await expectSteps(screen, allOpen);

    const toggleLoop = (): Promise<void> =>
      treeItem(screen, 'Loop on Items')
        .getByTestId('treeViewItemCollapsibleToggle')
        .first()
        .tap();
    await toggleLoop();
    await expectSteps(screen, allClosed);

    await toggleLoop();
    await expectSteps(screen, allOpen);
  });

  test('a step in the tree opens its settings', async ({ screen, browser }) => {
    await screen.getByTestId('toggleAllTreeViewItemsButton').tap();
    await treeItem(screen, selectedStep).getByRole('button').tap();

    await expect(
      browser
        .locator('#builder-right-sidebar-container')
        .getByText(selectedStep, { exact: false })
        .first(),
    ).toBeVisible();
  });
});
