import { QueueName } from '@openops/server-shared';
import {
  FAILED_ONE_TIME_JOB_RETENTION_SECONDS,
  getDefaultJobOptions,
} from '../../../src/app/workers/redis/job-options';

describe('getDefaultJobOptions', () => {
  it('keeps failed one-time jobs for a while so a stalled job can still be traced to its run', () => {
    expect(getDefaultJobOptions(QueueName.ONE_TIME)).toEqual({
      attempts: 0,
      removeOnComplete: true,
      removeOnFail: { age: FAILED_ONE_TIME_JOB_RETENTION_SECONDS },
    });
    expect(FAILED_ONE_TIME_JOB_RETENTION_SECONDS).toBe(3600);
  });

  it.each([QueueName.WEBHOOK, QueueName.SCHEDULED])(
    'removes failed %s jobs straight away',
    (queueName) => {
      expect(getDefaultJobOptions(queueName)).toEqual({
        attempts: 0,
        removeOnComplete: true,
        removeOnFail: true,
      });
    },
  );
});
