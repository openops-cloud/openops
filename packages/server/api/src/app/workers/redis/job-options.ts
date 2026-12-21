import { QueueName } from '@openops/server-shared';
import { DefaultJobOptions } from 'bullmq';

// When a worker dies mid-run, BullMQ fails its one-time job as stalled. The job
// is the only record of which run that was, so it must stay in the queue until
// the failed-job sweep has ended the run; the sweep then removes it. The age
// is a bound for BullMQ's own pruning, not how long jobs normally stay.
export const FAILED_ONE_TIME_JOB_RETENTION_SECONDS = 3600;

export function getDefaultJobOptions(queueName: QueueName): DefaultJobOptions {
  return {
    attempts: 0,
    removeOnComplete: true,
    removeOnFail:
      queueName === QueueName.ONE_TIME
        ? { age: FAILED_ONE_TIME_JOB_RETENTION_SECONDS }
        : true,
  };
}
