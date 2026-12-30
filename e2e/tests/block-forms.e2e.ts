import { describe } from '@e2e-dev/web';
import type { Locator, Screen } from 'e2e';
import { expect } from 'e2e';
import {
  addStep,
  expectSavedInput,
  selectOption,
  testStep,
} from '../support/builder.ts';
import { test } from '../support/test.ts';

const filterFields = (screen: Screen, index: number): Locator =>
  screen
    .getByTestId(`arrayPropertiesItem${index}`)
    .getByTestId('searchableSelectTrigger');

const removeFirstFilter = (screen: Screen): Promise<void> =>
  screen
    .getByTestId('arrayPropertiesItem0')
    .getByRole('button', 'Remove')
    .tap();

describe('block forms', { session: 'admin' }, () => {
  test('OpenOps Tables: Get Records returns the filtered rows', async ({
    app,
    screen,
    browser,
    api,
    createTable,
    createWorkflow,
  }) => {
    const tableName = await createTable([
      ['string', 'emptyString'],
      ['matching string', ''],
      ['', 'other row'],
    ]);
    await app.open(await createWorkflow());
    await addStep(
      { screen, browser, api },
      { block: 'OpenOps Tables', action: 'Get Records' },
    );
    await selectOption(
      screen,
      screen.getByTestId('searchableSelectTrigger').first(),
      tableName,
    );

    const filters = [
      { fieldName: 'string', filterType: 'Does not contain', value: '1' },
      { fieldName: 'emptyString', filterType: 'Is empty' },
      { fieldName: 'string', filterType: 'Contains', value: 'string' },
    ];
    for (const [index, filter] of filters.entries()) {
      await screen.getByTestId('appendNewArrayItemButton').tap();
      const fields = filterFields(screen, index);
      await selectOption(screen, fields.first(), filter.fieldName);
      await selectOption(screen, fields.nth(1), filter.filterType);
      if (filter.value) {
        await browser
          .locator(`[data-testid="arrayPropertiesItem${index}"] .tiptap`)
          .fill(filter.value);
      }
    }
    const savedFilters = filters.map(({ value, ...filter }) => ({
      ...filter,
      value: value ? { value } : {},
    }));
    await expectSavedInput(
      { browser, api },
      { tableName, filters: { filters: savedFilters } },
    );

    await removeFirstFilter(screen);
    await expectSavedInput(
      { browser, api },
      { tableName, filters: { filters: savedFilters.slice(1) } },
    );

    await testStep(screen);
    await expect(
      screen.getByText('matching string', { exact: false }).first(),
    ).toBeVisible();
    await expect(screen.getByText('other row', { exact: false })).toHaveCount(
      0,
    );
  });

  test('AWS: Get Price saves the filters that depend on the service', async ({
    app,
    screen,
    browser,
    api,
    createWorkflow,
  }) => {
    const attributes: Record<string, string> = {
      instanceCapacityMetal: '1',
      instanceType: 'c5.large',
      operatingSystem: 'Linux',
    };
    const service = {
      ServiceCode: 'AmazonEC2',
      AttributeNames: Object.keys(attributes),
    };
    const toOptions = (values: string[]) => ({
      disabled: false,
      options: values.map((value) => ({ label: value, value })),
    });

    // The app needs real AWS access to save a connection or to list prices.
    await browser.route(/\/api\/v1\/app-connections\?/, (route) =>
      route.fulfill({
        json: {
          data: [
            {
              id: 'e2eAwsConnection00001',
              created: '2026-01-01T00:00:00.000Z',
              updated: '2026-01-01T00:00:00.000Z',
              name: 'aws',
              type: 'CUSTOM_AUTH',
              projectId: 'e2eProject00000000001',
              status: 'ACTIVE',
              authProviderKey: 'AWS',
            },
          ],
          next: null,
          previous: null,
        },
      }),
    );
    await browser.route('**/api/v1/blocks/options', async (route) => {
      const { propertyName, input } = JSON.parse(route.request.postData ?? '');
      if (propertyName === 'service') {
        return route.fulfill({
          json: {
            disabled: false,
            options: [{ label: service.ServiceCode, value: service }],
          },
        });
      }
      if (input.propertyName === 'attributeValue') {
        return route.fulfill({
          json: toOptions(
            Object.keys(attributes)
              .filter((name) => name === input.attributeName)
              .map((name) => attributes[name]),
          ),
        });
      }
      if (propertyName === 'queryFilters') {
        return route.fulfill({
          json: {
            queryFilters: {
              type: 'ARRAY',
              displayName: 'Filters',
              required: true,
              defaultValue: [],
              properties: {
                attributeName: {
                  type: 'STATIC_DROPDOWN',
                  displayName: 'Attribute name',
                  required: true,
                  options: toOptions(service.AttributeNames),
                },
                attributeValue: {
                  type: 'DROPDOWN',
                  displayName: 'Attribute value',
                  required: true,
                  refreshers: ['attributeName'],
                },
              },
            },
          },
        });
      }
      return route.fulfill({ json: {} });
    });

    await app.open(await createWorkflow());
    await addStep(
      { screen, browser, api },
      { block: 'AWS', action: 'Get Price from Price Catalog' },
    );
    await screen.getByRole('combobox').first().tap();
    await screen.getByRole('option', 'aws').tap();
    await selectOption(
      screen,
      screen.getByTestId('searchableSelectTrigger').first(),
      service.ServiceCode,
    );

    const filters = Object.entries(attributes).map(
      ([attributeName, attributeValue]) => ({ attributeName, attributeValue }),
    );
    for (const [index, filter] of filters.entries()) {
      await screen.getByTestId('appendNewArrayItemButton').tap();
      const fields = filterFields(screen, index);
      await selectOption(screen, fields.first(), filter.attributeName);
      await selectOption(screen, fields.nth(1), filter.attributeValue);
    }
    const auth = "{{connections['aws']}}";
    await expectSavedInput(
      { browser, api },
      { auth, service, queryFilters: { queryFilters: filters } },
    );

    await removeFirstFilter(screen);
    await expectSavedInput(
      { browser, api },
      { auth, service, queryFilters: { queryFilters: filters.slice(1) } },
    );
  });
});
