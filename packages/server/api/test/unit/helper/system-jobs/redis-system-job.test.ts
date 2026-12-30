const mockAdd = jest.fn();
const mockGetJobs = jest.fn();

jest.mock('bullmq', () => ({
  Queue: jest.fn().mockImplementation(() => ({
    add: mockAdd,
    getJobs: mockGetJobs,
    waitUntilReady: jest.fn().mockResolvedValue(undefined),
  })),
  Worker: jest.fn().mockImplementation(() => ({
    waitUntilReady: jest.fn().mockResolvedValue(undefined),
  })),
}));

jest.mock('@openops/server-shared', () => ({
  createRedisClient: jest.fn().mockReturnValue({}),
  logger: { info: jest.fn(), debug: jest.fn() },
}));

import { SystemJobName } from '../../../../src/app/helper/system-jobs/common';
import { redisSystemJobSchedulerService } from '../../../../src/app/helper/system-jobs/redis-system-job';

describe('redisSystemJobSchedulerService.upsertJob', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockGetJobs.mockResolvedValue([]);
    await redisSystemJobSchedulerService.init();
  });

  it('keeps finished runs by default', async () => {
    await redisSystemJobSchedulerService.upsertJob({
      job: { name: SystemJobName.OAUTH_CLEANUP, data: {} },
      schedule: { type: 'repeated', cron: '0 * * * *' },
    });

    expect(mockAdd).toHaveBeenCalledWith(
      SystemJobName.OAUTH_CLEANUP,
      {},
      { repeat: { pattern: '0 * * * *', tz: 'UTC' } },
    );
  });

  it('has the queue drop finished runs of a job that asks for it', async () => {
    await redisSystemJobSchedulerService.upsertJob({
      job: {
        name: SystemJobName.OAUTH_CLEANUP,
        data: {},
        discardFinishedRuns: true,
      },
      schedule: { type: 'repeated', cron: '*/5 * * * *' },
    });

    expect(mockAdd).toHaveBeenCalledWith(
      SystemJobName.OAUTH_CLEANUP,
      {},
      {
        repeat: { pattern: '*/5 * * * *', tz: 'UTC' },
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  });
});
