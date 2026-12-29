import { describe, test } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';

describe('sign-in', { tags: ['smoke'] }, () => {
  test('a visitor who opens a page is sent to the sign-in form', async ({
    app,
    screen,
    browser,
  }) => {
    await app.open('/flows');

    await expect(browser).toHaveURL(/\/sign-in/);
    await expect(screen.getByLabel('Email')).toBeVisible();
    await expect(screen.getByLabel('Password')).toBeVisible();
    await expect(screen.getByRole('button', 'Sign in')).toBeVisible();
  });

  const rejectedSignIns = [
    {
      reason: 'a wrong password',
      email: () => credentials.user('admin').username,
    },
    { reason: 'an unknown user', email: () => 'nobody@example.com' },
  ];

  for (const { reason, email } of rejectedSignIns) {
    test(`${reason} shows an error`, async ({ app, screen, browser }) => {
      await app.open('/sign-in');
      await screen.getByLabel('Email').fill(email());
      await screen.getByLabel('Password').fill('wrong-password');
      await screen.getByRole('button', 'Sign in').tap();

      await expect(
        screen.getByText('Invalid email or password').first(),
      ).toBeVisible();
      await expect(browser).toHaveURL(/\/sign-in/);
    });
  }
});
