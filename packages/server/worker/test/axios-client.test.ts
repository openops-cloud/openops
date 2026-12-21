import http from 'node:http';
import { AddressInfo } from 'node:net';
import {
  ApplicationAxiosError,
  AxiosClient,
} from '../src/lib/api/axios-client';

describe('AxiosClient', () => {
  const fakeToken = 'fake-worker-token-value';

  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      request.resume();
      request.on('end', () => {
        response.statusCode = 500;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: 'internal' }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function captureError(
    call: (client: AxiosClient) => Promise<unknown>,
  ): Promise<ApplicationAxiosError> {
    try {
      await call(new AxiosClient(baseUrl, fakeToken));
    } catch (error) {
      return error as ApplicationAxiosError;
    }
    throw new Error('Expected the request to fail');
  }

  it('should not put request headers in the error message', async () => {
    const error = await captureError((client) =>
      client.post('/v1/worker-machines/heartbeat', { cpu: 1 }),
    );

    expect(AxiosClient.isApplicationAxiosError(error)).toBe(true);
    expect(error.message).not.toContain(fakeToken);
    expect(JSON.parse(error.message)).toEqual({
      message: 'Request failed with status code 500',
      request: { method: 'POST', url: '/v1/worker-machines/heartbeat' },
      response: {
        status: 500,
        headers: expect.objectContaining({
          'content-type': 'application/json',
        }),
        data: { error: 'internal' },
      },
    });
  });

  it('should keep the axios error for callers', async () => {
    const error = await captureError((client) =>
      client.get('/v1/engine/flows', { params: { id: '1' } }),
    );

    expect(error.message).not.toContain(fakeToken);
    expect(error.error.response?.status).toBe(500);
  });
});
