import type { Browser } from '@e2e-dev/web';
import type { Locator, Screen } from 'e2e';
import { expect } from 'e2e';
import type { Api } from './test.ts';

export const getWorkflowId = async (browser: Browser): Promise<string> => {
  await expect(browser).toHaveURL(/\/flows\/[A-Za-z0-9_-]+/);
  return new URL(await browser.url()).pathname.split('/')[2];
};

export const chooseAction = async (
  screen: Screen,
  name: 'Tree view' | 'Version History' | 'Run Logs',
): Promise<void> => {
  // The app renders this button inside a second button with the same name.
  await screen.getByRole('button', 'Actions').last().tap();
  await screen.getByRole('menuitem', name).tap();
  await expect(screen.getByRole('menuitem', name)).toHaveCount(0);
};

type Builder = { screen: Screen; browser: Browser; api: Api };

type SavedStep = {
  displayName: string;
  settings: { input: Record<string, unknown> };
};

// The builder saves with a delay, and a step test uses the saved version.
const readSavedStep = async ({
  browser,
  api,
}: Omit<Builder, 'screen'>): Promise<SavedStep | undefined> => {
  const response = await api(`/flows/${await getWorkflowId(browser)}`);
  const workflow = (await response.json()) as {
    version: { trigger: { nextAction?: SavedStep } };
  };
  return workflow.version.trigger.nextAction;
};

export const addStep = async (
  { screen, browser, api }: Builder,
  { block, action }: { block: string; action: string },
): Promise<void> => {
  // The test id is on the icon, but its parent takes the click.
  await browser
    .locator('div:has(> [data-testid="addBlockPlusIcon"])')
    .last()
    .tap();
  const picker = screen.getByRole('dialog');
  await picker.getByPlaceholder('Search').fill(block);
  await picker.getByText(block, { exact: true }).first().tap();
  await picker
    .getByTestId('blocksList')
    .getByText(action, { exact: true })
    .first()
    .tap();
  await expect(screen.getByText(`2. ${action}`).first()).toBeVisible();
  await expect
    .poll(async () => (await readSavedStep({ browser, api }))?.displayName)
    .toBe(action);
};

export const expectSavedInput = async (
  builder: Omit<Builder, 'screen'>,
  expected: Record<string, unknown>,
): Promise<void> => {
  await expect
    .poll(async () => (await readSavedStep(builder))?.settings.input)
    .toMatchObject(expected);
};

export const testStep = async (screen: Screen): Promise<void> => {
  await screen.getByRole('tab', 'Test').tap();
  await screen.getByRole('button', /^Test Step/).tap();
  await expect(screen.getByText('Tested Successfully').first()).toBeVisible({
    timeout: 60_000,
  });
};

export const selectOption = async (
  screen: Screen,
  field: Locator,
  option: string,
): Promise<void> => {
  await field.tap();
  await screen.getByTestId('searchableSelectInput').fill(option);
  await screen
    .getByTestId('searchableSelectOption')
    .getByText(option, { exact: true })
    .tap();
  await expect(screen.getByTestId('searchableSelectContent')).toHaveCount(0);
};
