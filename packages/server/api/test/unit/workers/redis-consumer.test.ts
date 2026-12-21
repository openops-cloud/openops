const workerInstances: Record<string, MockWorker> = {};
const jobFromId = jest.fn();

type MockWorker = {
  opts: Record<string, unknown>;
  on: jest.Mock;
  waitUntilReady: jest.Mock;
  startStalledCheckTimer: jest.Mock;
};

jest.mock('bullmq', () => ({
  Worker: jest
    .fn()
    .mockImplementation(
      (queueName: string, _processor: null, opts: Record<string, unknown>) => {
        workerInstances[queueName] = {
          opts,
          on: jest.fn(),
          waitUntilReady: jest.fn().mockResolvedValue(undefined),
          startStalledCheckTimer: jest.fn().mockResolvedValue(undefined),
        };
        return workerInstances[queueName];
      },
    ),
  Job: { fromId: jobFromId },
}));

jest.mock('@openops/server-shared', () => ({
  ...jest.requireActual('@openops/server-shared'),
  createRedisClient: jest.fn().mockReturnValue({}),
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  },
}));

jest.mock('../../../src/app/workers/redis/redis-rate-limiter', () => ({
  redisRateLimiter: {
    onCompleteOrFailedJob: jest.fn().mockResolvedValue(undefined),
  },
}));

import {
  flowTimeoutSandbox,
  JobStatus,
  ONE_TIME_JOB_LEASE_MS,
  QueueName,
} from '@openops/server-shared';
import { redisConsumer } from '../../../src/app/workers/redis/redis-consumer';

describe('redisConsumer', () => {
  beforeAll(async () => {
    await redisConsumer.init();
  });

  beforeEach(() => {
    jobFromId.mockReset();
  });

  describe('init', () => {
    it('hands out one-time jobs with the long lock, so a worker that never renews keeps its job', () => {
      expect(workerInstances[QueueName.ONE_TIME].opts.lockDuration).toBe(
        (flowTimeoutSandbox + 60 * 3) * 1000,
      );
    });

    it('checks one-time jobs for a lapsed lease twice per lease, and the other queues as before', () => {
      expect(workerInstances[QueueName.ONE_TIME].opts.stalledInterval).toBe(
        ONE_TIME_JOB_LEASE_MS / 2,
      );
      expect(workerInstances[QueueName.WEBHOOK].opts.stalledInterval).toBe(
        30000,
      );
      expect(workerInstances[QueueName.SCHEDULED].opts.stalledInterval).toBe(
        30000,
      );
    });
  });

  describe('update', () => {
    type MockJob = {
      opts: { removeOnFail: unknown };
      moveToFailed: jest.Mock;
      moveToCompleted: jest.Mock;
    };

    function activeJob(removeOnFail: unknown): MockJob & {
      removeOnFailWhenFailed: () => unknown;
    } {
      let removeOnFailWhenFailed: unknown;
      const job: MockJob = {
        opts: { removeOnFail },
        moveToFailed: jest.fn().mockImplementation(async () => {
          removeOnFailWhenFailed = job.opts.removeOnFail;
        }),
        moveToCompleted: jest.fn().mockResolvedValue(undefined),
      };
      return Object.assign(job, {
        removeOnFailWhenFailed: () => removeOnFailWhenFailed,
      });
    }

    it.each(Object.values(QueueName))(
      'has the queue remove a failed %s job in the same step that fails it',
      async (queueName) => {
        const job = activeJob({ age: 3600 });
        jobFromId.mockResolvedValue(job);

        await redisConsumer.update({
          queueName,
          executionCorrelationId: 'job-1',
          status: JobStatus.FAILED,
          message: 'engine crashed',
          token: 'queue-token',
        });

        expect(job.moveToFailed).toHaveBeenCalledWith(
          new Error('engine crashed'),
          'queue-token',
          false,
        );
        expect(job.removeOnFailWhenFailed()).toBe(true);
      },
    );

    it('completes a job without failing it', async () => {
      const job = activeJob({ age: 3600 });
      jobFromId.mockResolvedValue(job);

      await redisConsumer.update({
        queueName: QueueName.ONE_TIME,
        executionCorrelationId: 'job-1',
        status: JobStatus.COMPLETED,
        message: 'Flow succeeded',
        token: 'queue-token',
      });

      expect(job.moveToCompleted).toHaveBeenCalledWith(
        {},
        'queue-token',
        false,
      );
      expect(job.moveToFailed).not.toHaveBeenCalled();
    });
  });
});
