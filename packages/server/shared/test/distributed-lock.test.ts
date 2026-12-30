const mockAcquire = jest.fn();

class MockResourceLockedError extends Error {}

class MockExecutionError extends Error {
  attempts: Promise<{ votesAgainst: Map<unknown, Error> }>[];

  constructor(reasons: Error[]) {
    super('The operation was unable to achieve a quorum.');
    this.attempts = [
      Promise.resolve({
        votesAgainst: new Map(reasons.map((reason, index) => [index, reason])),
      }),
    ];
  }
}

jest.mock('redlock', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({ acquire: mockAcquire })),
  ExecutionError: MockExecutionError,
  ResourceLockedError: MockResourceLockedError,
}));

jest.mock('../src/lib/cache/redis-connection', () => ({
  createRedisClient: jest.fn().mockReturnValue({}),
}));

const mockHandleException = jest.fn();
jest.mock('../src/lib/exception-handler', () => ({
  exceptionHandler: { handle: mockHandleException },
}));

jest.mock('../src/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn() },
}));

jest.mock('../src/lib/system', () => ({
  AppSystemProp: { QUEUE_MODE: 'QUEUE_MODE' },
  QueueMode: { REDIS: 'REDIS', MEMORY: 'MEMORY' },
  system: { getOrThrow: jest.fn().mockReturnValue('REDIS') },
}));

import { distributedLock, initializeLock } from '../src/lib/distributed-lock';

describe('distributedLock.tryAcquireLock (Redis)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    initializeLock();
  });

  it('asks for the lock once, with no retries, and returns it', async () => {
    const lock = { release: jest.fn() };
    mockAcquire.mockResolvedValue(lock);

    const result = await distributedLock.tryAcquireLock({
      key: 'job',
      timeout: 5000,
    });

    expect(mockAcquire).toHaveBeenCalledWith(['job'], 5000, { retryCount: 0 });
    expect(result).toBe(lock);
  });

  it('returns null when the lock is held', async () => {
    mockAcquire.mockRejectedValue(
      new MockExecutionError([new MockResourceLockedError('locked')]),
    );

    const result = await distributedLock.tryAcquireLock({ key: 'job' });

    expect(result).toBeNull();
    expect(mockHandleException).not.toHaveBeenCalled();
  });

  it('rethrows when Redis refused the request for another reason', async () => {
    const failure = new MockExecutionError([new Error('READONLY replica')]);
    mockAcquire.mockRejectedValue(failure);

    await expect(distributedLock.tryAcquireLock({ key: 'job' })).rejects.toBe(
      failure,
    );
    expect(mockHandleException).toHaveBeenCalled();
  });

  it('rethrows a failure that is not about the lock at all', async () => {
    mockAcquire.mockRejectedValue(new Error('connection refused'));

    await expect(
      distributedLock.tryAcquireLock({ key: 'job' }),
    ).rejects.toThrow('connection refused');
    expect(mockHandleException).toHaveBeenCalled();
  });
});
