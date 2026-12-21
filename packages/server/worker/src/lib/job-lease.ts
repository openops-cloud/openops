import {
  AppSystemProp,
  createRedisClient,
  logger,
  ONE_TIME_JOB_LEASE_MS,
  ONE_TIME_JOB_LEASE_RENEW_INTERVAL_MS,
  QueueMode,
  QueueName,
  system,
} from '@openops/server-shared';
import { isNil } from '@openops/shared';
import { Job, Queue } from 'bullmq';

let oneTimeQueue: Queue | undefined;

// Only used to reach the locks of one-time jobs; this process never adds jobs
// to the queue or takes jobs from it.
function getOneTimeQueue(): Queue {
  oneTimeQueue ??= new Queue(QueueName.ONE_TIME, {
    connection: createRedisClient(),
  });
  return oneTimeQueue;
}

type LeasedJob = {
  id: string;
  queueToken?: string;
};

/**
 * Takes a short lease on a one-time job and keeps renewing it while this worker
 * runs the job. If the worker dies, the renewals stop, the lease lapses and the
 * API ends the run instead of leaving it RUNNING.
 *
 * The lease is the job's lock, renewed straight in Redis, so a restart of the
 * API does not make it lapse. Jobs of other queues keep their long lock, and so
 * does a job from an API that sent no queue token.
 *
 * Returns a function that stops the renewals; call it once the job is done.
 */
export function startJobLeaseRenewal(
  queueName: QueueName,
  { id, queueToken }: LeasedJob,
): () => void {
  if (
    queueName !== QueueName.ONE_TIME ||
    isNil(queueToken) ||
    system.get<QueueMode>(AppSystemProp.QUEUE_MODE) !== QueueMode.REDIS
  ) {
    return () => undefined;
  }

  let job: Job | undefined;
  let stopped = false;
  let renewing = false;

  const stop = (): void => {
    stopped = true;
    clearInterval(interval);
  };

  const renewLease = async (): Promise<void> => {
    job ??= await Job.fromId(getOneTimeQueue(), id);
    if (isNil(job)) {
      stop();
      return;
    }

    const renewed = await job.extendLock(queueToken, ONE_TIME_JOB_LEASE_MS);
    if (!renewed && !stopped) {
      // The lease lapsed, so the API ends the run. Renewing again cannot bring
      // the lease back.
      logger.warn('Lost the lease of a one-time job', { jobId: id });
      stop();
    }
  };

  const tick = (): void => {
    if (renewing) {
      return;
    }
    renewing = true;
    renewLease()
      .catch((error) => {
        // A single missed renewal is fine; the lease allows for two.
        logger.warn('Failed to renew the lease of a one-time job', {
          jobId: id,
          error,
        });
      })
      .finally(() => {
        renewing = false;
      });
  };

  const interval = setInterval(tick, ONE_TIME_JOB_LEASE_RENEW_INTERVAL_MS);
  // The job is handed out with a long lock. The first renewal swaps it for the
  // short lease, so it must not wait for the first interval.
  tick();

  return stop;
}
