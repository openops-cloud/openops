import { databaseConnection } from '../../../../src/app/database/database-connection';
import { userService } from '../../../../src/app/user/user-service';
import { createMockUser } from '../../../helpers/mocks';

beforeAll(async () => {
  await databaseConnection().initialize();
});

afterAll(async () => {
  await databaseConnection().destroy();
});

describe('userService.getUserByEmail', () => {
  it('finds a user stored with capitals whatever the letter case of the lookup', async () => {
    const stored = createMockUser({ email: 'Mixed.Case@example.com' });
    await databaseConnection().getRepository('user').save(stored);

    for (const lookup of [
      'Mixed.Case@example.com',
      'mixed.case@example.com',
      'MIXED.CASE@EXAMPLE.COM',
      '  mixed.case@example.com  ',
    ]) {
      const found = await userService.getUserByEmail(lookup);
      expect(found?.id).toBe(stored.id);
    }
  });

  it('returns null when no user has the email', async () => {
    expect(await userService.getUserByEmail('nobody@example.com')).toBeNull();
  });
});
