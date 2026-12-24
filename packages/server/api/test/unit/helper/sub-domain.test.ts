import { getSubDomain } from '../../../src/app/helper/sub-domain';

describe('getSubDomain', () => {
  it.each([
    ['http://localhost:8080', 'http://localhost:8080', 'localhost'],
    ['http://localhost:4200', 'http://localhost:3001', 'localhost'],
    ['http://localhost', 'http://localhost', 'localhost'],
    [
      'https://app.example.com:8443/sign-in',
      'https://tables.example.com:9443',
      '.example.com',
    ],
    ['https://app.example.com', 'https://app.example.com', 'app.example.com'],
    ['https://app.example.com', 'https://tables.example.com', '.example.com'],
    ['http://10.0.0.5:8080', 'http://10.0.0.5:8080', '10.0.0.5'],
  ])('returns the domain of %s and %s as %s', (frontend, tables, expected) => {
    expect(getSubDomain(frontend, tables)).toBe(expected);
  });
});
