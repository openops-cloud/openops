import { test } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';

test.setup(
  'sign in as the admin user',
  { sessions: ['admin'] },
  async ({ app, screen, session }) => {
    const admin = credentials.user('admin');

    await app.open('/sign-in');
    await screen.getByLabel('Email').fill(admin.username);
    await screen.getByLabel('Password').fill(admin.password);
    await screen.getByRole('button', 'Sign in').tap();
    await expect(screen.getByRole('link', 'Workflows').first()).toBeVisible();

    await session.save('admin');
  },
);
