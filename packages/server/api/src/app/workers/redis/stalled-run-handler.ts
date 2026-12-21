import { distributedLock, logger } from '@openops/server-shared';
import { FlowRunStatus } from '@openops/shared';
import { flowRunService } from '../../flows/flow-run/flow-run-service';

// BullMQ fails a job with this reason when its lock lapsed and
// maxStalledCount is 0, i.e. the worker holding it stopped renewing the lease.
const STALLED_JOB_REASON = 'job stalled more than allowable limit';

export const WORKER_LOST_REASON =
  'The worker running this workflow stopped responding';

// The same pace as the stalled check that fails the jobs. A worker dying is
// rare, so finding its jobs a few seconds sooner is not worth more reads.
export const FAILED_ONE_TIME_JOB_SWEEP_INTERVAL_MS = 15_000;

// Long enough to end one run; several app instances sweep the same queue.
const FAILED_JOB_LOCK_TIMEOUT_MS = 30_000;

// A stalled job leaves its run in one of these states when the worker died.
// Any other state was reported by a worker that was still alive: a paused run
// waits for its resume, and a finished run is final.
const STATUSES_LEFT_BY_A_DEAD_WORKER = [
  FlowRunStatus.RUNNING,
  FlowRunStatus.SCHEDULED,
];

type FailedOneTimeJob = {
  id?: string;
  data: {
    runId: string;
    projectId: string;
  };
  failedReason: string;
  isFailed: () => Promise<boolean>;
  remove: () => Promise<void>;
};

type FailedOneTimeJobSource = {
  getFailed: () => Promise<FailedOneTimeJob[]>;
  getJob: (jobId: string) => Promise<FailedOneTimeJob | undefined>;
};

/**
 * Ends the runs of one-time jobs that BullMQ failed as stalled, then removes
 * the jobs. A stalled job means its worker died mid-run, so nothing else will
 * ever report a final status for the run.
 *
 * Every failed one-time job is removed here, whatever its reason: a failed job
 * left in the queue blocks a later job with the same id, such as the resume of
 * a paused run or the next run of a scheduled flow.
 */
export async function handleFailedOneTimeJobs(
  queue: FailedOneTimeJobSource,
): Promise<void> {
  const failedJobs = await queue.getFailed();

  for (const { id } of failedJobs) {
    if (!id) {
      continue;
    }
    try {
      await handleFailedOneTimeJob(queue, id);
    } catch (error) {
      // The job stays in the queue, so the next sweep tries again.
      logger.warn('Failed to handle a failed one-time job', {
        jobId: id,
        error,
      });
    }
  }
}

async function handleFailedOneTimeJob(
  queue: FailedOneTimeJobSource,
  jobId: string,
): Promise<void> {
  const lock = await distributedLock.acquireLock({
    key: `failedOneTimeJob:${jobId}`,
    timeout: FAILED_JOB_LOCK_TIMEOUT_MS,
  });

  try {
    // Read the job again under the lock: another app instance may have handled
    // it, and a new job may already be queued under the same id.
    const job = await queue.getJob(jobId);
    if (!job || !(await job.isFailed())) {
      return;
    }

    if (job.failedReason === STALLED_JOB_REASON) {
      await endRunOfDeadWorker(job.data.runId, job.data.projectId);
    }

    await job.remove();
  } finally {
    await lock.release();
  }
}

async function endRunOfDeadWorker(
  runId: string,
  projectId: string,
): Promise<void> {
  const flowRun = await flowRunService.getOneOrThrow({
    id: runId,
    projectId,
  });

  if (!STATUSES_LEFT_BY_A_DEAD_WORKER.includes(flowRun.status)) {
    return;
  }

  logger.warn('Ending a run whose worker stopped renewing the job lease', {
    runId,
    status: flowRun.status,
  });

  await flowRunService.updateStatus({
    flowRunId: runId,
    projectId,
    status: FlowRunStatus.INTERNAL_ERROR,
    terminationReason: WORKER_LOST_REASON,
    executionState: null,
    tasks: flowRun.tasks ?? 0,
    tags: flowRun.tags ?? [],
    duration: flowRun.duration,
  });
}

/**
 * Looks for failed one-time jobs on an interval. Polling the queue, rather
 * than listening for BullMQ's `failed` event, also picks up jobs that failed
 * while this app instance was down or that another instance did not handle.
 *
 * Returns a function that stops the sweep.
 */
export function startFailedOneTimeJobSweep(
  queue: FailedOneTimeJobSource,
): () => void {
  let sweeping = false;

  const interval = setInterval(() => {
    if (sweeping) {
      return;
    }
    sweeping = true;
    handleFailedOneTimeJobs(queue)
      .catch((error) => {
        logger.warn('Failed to look for failed one-time jobs', { error });
      })
      .finally(() => {
        sweeping = false;
      });
  }, FAILED_ONE_TIME_JOB_SWEEP_INTERVAL_MS);
  interval.unref();

  return () => clearInterval(interval);
}
