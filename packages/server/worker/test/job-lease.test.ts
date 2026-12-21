const queueConstructor = jest.fn();
const jobFromId = jest.fn();
const extendLock = jest.fn();
const getQueueMode = jest.fn();
const warn = jest.fn();

jest.mock('bullmq', () => ({
  Queue: jest.fn().mockImplementation((...args: unknown[]) => {
    queueConstructor(...args);
    return { name: args[0] };
  }),
  Job: { fromId: (...args: unknown[]): unknown => jobFromId(...args) },
}));

jest.mock('@openops/server-shared', () => {
  const actual = jest.requireActual('@openops/server-shared');
  return {
    ...actual,
    createRedisClient: jest.fn().mockReturnValue({}),
    system: {
      ...actual.system,
      get: (...args: unknown[]): unknown => getQueueMode(...args),
    },
    logger: { debug: jest.fn(), info: jest.fn(), warn, error: jest.fn() },
  };
});

import {
  ONE_TIME_JOB_LEASE_MS,
  ONE_TIME_JOB_LEASE_RENEW_INTERVAL_MS,
  QueueMode,
  QueueName,
} from '@openops/server-shared';
import { startJobLeaseRenewal } from '../src/lib/job-lease';

const oneTimeJob = { id: 'job-1', queueToken: 'queue-token' };

describe('startJobLeaseRenewal', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    getQueueMode.mockReturnValue(QueueMode.REDIS);
    extendLock.mockResolvedValue(1);
    jobFromId.mockResolvedValue({ extendLock });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('takes the lease as soon as a one-time job starts, then renews it on every interval until stopped', async () => {
    const stop = startJobLeaseRenewal(QueueName.ONE_TIME, oneTimeJob);

    await jest.advanceTimersByTimeAsync(0);
    expect(jobFromId).toHaveBeenCalledWith(
      expect.objectContaining({ name: QueueName.ONE_TIME }),
      'job-1',
    );
    expect(extendLock).toHaveBeenCalledTimes(1);
    expect(extendLock).toHaveBeenCalledWith(
      'queue-token',
      ONE_TIME_JOB_LEASE_MS,
    );

    await jest.advanceTimersByTimeAsync(
      ONE_TIME_JOB_LEASE_RENEW_INTERVAL_MS * 3,
    );
    expect(extendLock).toHaveBeenCalledTimes(4);
    expect(jobFromId).toHaveBeenCalledTimes(1);

    stop();
    await jest.advanceTimersByTimeAsync(
      ONE_TIME_JOB_LEASE_RENEW_INTERVAL_MS * 3,
    );
    expect(extendLock).toHaveBeenCalledTimes(4);
  });

  it('does not renew when the API sent no queue token, as an older API does', async () => {
    const stop = startJobLeaseRenewal(QueueName.ONE_TIME, { id: 'job-1' });

    await jest.advanceTimersByTimeAsync(
      ONE_TIME_JOB_LEASE_RENEW_INTERVAL_MS * 3,
    );
    expect(jobFromId).not.toHaveBeenCalled();
    expect(extendLock).not.toHaveBeenCalled();

    stop();
  });

  it.each([QueueName.WEBHOOK, QueueName.SCHEDULED])(
    'does not renew %s jobs, which keep a long lock',
    async (queueName) => {
      const stop = startJobLeaseRenewal(queueName, oneTimeJob);

      await jest.advanceTimersByTimeAsync(
        ONE_TIME_JOB_LEASE_RENEW_INTERVAL_MS * 3,
      );
      expect(extendLock).not.toHaveBeenCalled();

      stop();
    },
  );

  it('does not renew when the queue is kept in memory', async () => {
    getQueueMode.mockReturnValue(QueueMode.MEMORY);
    const stop = startJobLeaseRenewal(QueueName.ONE_TIME, oneTimeJob);

    await jest.advanceTimersByTimeAsync(
      ONE_TIME_JOB_LEASE_RENEW_INTERVAL_MS * 3,
    );
    expect(queueConstructor).not.toHaveBeenCalled();
    expect(extendLock).not.toHaveBeenCalled();

    stop();
  });

  it('keeps renewing after a renewal throws', async () => {
    extendLock.mockRejectedValueOnce(new Error('redis blip'));
    const stop = startJobLeaseRenewal(QueueName.ONE_TIME, oneTimeJob);

    await jest.advanceTimersByTimeAsync(
      ONE_TIME_JOB_LEASE_RENEW_INTERVAL_MS * 2,
    );
    expect(extendLock).toHaveBeenCalledTimes(3);

    stop();
  });

  it('stops renewing and warns once the lease is lost', async () => {
    extendLock.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    const stop = startJobLeaseRenewal(QueueName.ONE_TIME, oneTimeJob);

    await jest.advanceTimersByTimeAsync(
      ONE_TIME_JOB_LEASE_RENEW_INTERVAL_MS * 4,
    );
    expect(extendLock).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);

    stop();
  });

  it('does not warn when the job finished while a renewal was on its way', async () => {
    let finishRenewal: (result: number) => void = () => undefined;
    extendLock.mockReturnValueOnce(
      new Promise<number>((resolve) => {
        finishRenewal = resolve;
      }),
    );
    const stop = startJobLeaseRenewal(QueueName.ONE_TIME, oneTimeJob);
    await jest.advanceTimersByTimeAsync(0);

    stop();
    finishRenewal(0);
    await jest.advanceTimersByTimeAsync(0);

    expect(warn).not.toHaveBeenCalled();
  });

  it('does not renew a job that is no longer in the queue', async () => {
    jobFromId.mockResolvedValue(undefined);
    const stop = startJobLeaseRenewal(QueueName.ONE_TIME, oneTimeJob);

    await jest.advanceTimersByTimeAsync(
      ONE_TIME_JOB_LEASE_RENEW_INTERVAL_MS * 3,
    );
    expect(jobFromId).toHaveBeenCalledTimes(1);
    expect(extendLock).not.toHaveBeenCalled();

    stop();
  });

  it('does not start a renewal while the previous one is still waiting for Redis', async () => {
    extendLock.mockReturnValueOnce(new Promise<number>(() => undefined));
    const stop = startJobLeaseRenewal(QueueName.ONE_TIME, oneTimeJob);

    await jest.advanceTimersByTimeAsync(
      ONE_TIME_JOB_LEASE_RENEW_INTERVAL_MS * 3,
    );
    expect(extendLock).toHaveBeenCalledTimes(1);

    stop();
  });
});
