import { distributedLock, logger } from '@openops/server-shared';
import {
  ApplicationError,
  EngineHttpResponse,
  ErrorCode,
  FlowRun,
  FlowRunStatus,
  isNil,
  ProgressUpdateType,
} from '@openops/shared';
import { StatusCodes } from 'http-status-codes';
import { flowRunService } from '../../flows/flow-run/flow-run-service';
import { webhookResponseWatcher } from '../helper/webhook-response-watcher';

// BullMQ fails a job with this reason when its lock lapsed and
// maxStalledCount is 0, i.e. the worker holding it stopped renewing the lease.
const STALLED_JOB_REASON = 'job stalled more than allowable limit';

export const WORKER_LOST_REASON =
  'The worker running this workflow stopped responding';

// A worker dying is rare, so finding its jobs a few seconds sooner is not
// worth more reads.
export const FAILED_ONE_TIME_JOB_SWEEP_INTERVAL_MS = 15_000;

// Long enough to end one run; several app instances sweep the same queue.
const FAILED_JOB_LOCK_TIMEOUT_MS = 30_000;

// A stalled job leaves its run in one of these states when the worker died.
// Any other state was reported by a worker that was still alive: a paused run
// waits for its resume, and a finished run is final.
const STATUSES_LEFT_BY_A_DEAD_WORKER = new Set<FlowRunStatus>([
  FlowRunStatus.RUNNING,
  FlowRunStatus.SCHEDULED,
]);

// The same reply the update-run route sends when a worker reports that a run
// ended with an internal error.
const INTERNAL_ERROR_WEBHOOK_RESPONSE: EngineHttpResponse = {
  status: StatusCodes.INTERNAL_SERVER_ERROR,
  body: {
    message: 'An internal error has occurred',
  },
  headers: {},
};

// A run started through the synchronous webhook has a caller waiting for it.
const PROGRESS_UPDATES_WITH_A_WAITING_CALLER = new Set<ProgressUpdateType>([
  ProgressUpdateType.WEBHOOK_RESPONSE,
  ProgressUpdateType.WEBHOOK_RESPONSE_ON_PAUSE,
]);

type FailedOneTimeJobData = {
  runId: string;
  projectId: string;
  synchronousHandlerId?: string | null;
  progressUpdateType?: ProgressUpdateType;
};

type FailedOneTimeJob = {
  id?: string;
  data: FailedOneTimeJobData;
  // When the queue handed the job to a worker, in milliseconds.
  processedOn?: number;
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

    const jobContext: JobLogContext = {
      flowRunId: job.data.runId,
      projectId: job.data.projectId,
      jobId,
    };

    if (job.failedReason === STALLED_JOB_REASON) {
      const runEnded = await endRunOfDeadWorker(jobContext, job.processedOn);
      if (runEnded) {
        await replyToWaitingCaller(job.data, jobContext);
      }
    } else {
      logger.info('Removing a failed one-time job that did not stall', {
        ...jobContext,
        failedReason: job.failedReason,
      });
    }

    await job.remove();
  } finally {
    await lock.release();
  }
}

// The fields every log line about a failed job carries. `flowRunId` is the name
// the other run logs use, and `jobId` is what the worker logs for its lease.
type JobLogContext = {
  flowRunId: string;
  projectId: string;
  jobId: string;
};

/**
 * Returns whether the run was ended here. It is not when a live worker left it
 * paused or finished, when a later execution has taken the run over, or when
 * the run no longer exists.
 */
async function endRunOfDeadWorker(
  jobContext: JobLogContext,
  jobHandedOutAt: number | undefined,
): Promise<boolean> {
  const { flowRunId, projectId } = jobContext;
  const flowRun = await getRunIfItExists(jobContext);

  if (isNil(flowRun)) {
    return false;
  }

  if (!STATUSES_LEFT_BY_A_DEAD_WORKER.has(flowRun.status)) {
    logger.info(
      'Removing the stalled job of a run that is paused or finished',
      { ...jobContext, status: flowRun.status },
    );
    return false;
  }

  if (hasRunPausedSince(flowRun, jobHandedOutAt)) {
    logger.info('Not ending a run for a stalled job of an earlier execution', {
      ...jobContext,
      status: flowRun.status,
    });
    return false;
  }

  logger.warn('Ending a run whose worker stopped renewing the job lease', {
    ...jobContext,
    status: flowRun.status,
    jobHandedOutAt: isNil(jobHandedOutAt)
      ? undefined
      : new Date(jobHandedOutAt).toISOString(),
  });

  const endedRun = await flowRunService.updateStatus({
    flowRunId,
    projectId,
    status: FlowRunStatus.INTERNAL_ERROR,
    terminationReason: WORKER_LOST_REASON,
    executionState: null,
    tasks: flowRun.tasks ?? 0,
    tags: flowRun.tags ?? [],
    duration: flowRun.duration,
  });

  return !isNil(endedRun);
}

// A run records the time whenever it pauses or ends. A time after the job was
// handed out means the job's own execution already reported a pause. If the run
// is running again, a later execution resumed it, under a job of its own. The
// stalled job was only never marked complete, and that run is not its to end.
function hasRunPausedSince(
  flowRun: FlowRun,
  jobHandedOutAt: number | undefined,
): boolean {
  if (isNil(jobHandedOutAt) || isNil(flowRun.finishTime)) {
    return false;
  }

  return new Date(flowRun.finishTime).getTime() > jobHandedOutAt;
}

// A run is deleted together with its flow. Its stalled job then has nothing to
// end, and must still be removed instead of being tried again on every sweep.
async function getRunIfItExists(
  jobContext: JobLogContext,
): Promise<FlowRun | undefined> {
  try {
    return await flowRunService.getOneOrThrow({
      id: jobContext.flowRunId,
      projectId: jobContext.projectId,
    });
  } catch (error) {
    if (
      error instanceof ApplicationError &&
      error.error.code === ErrorCode.FLOW_RUN_NOT_FOUND
    ) {
      logger.info('The run of a stalled job no longer exists', jobContext);
      return undefined;
    }
    throw error;
  }
}

/**
 * Answers the request that waits for the run on the synchronous webhook, such
 * as the HTTP step of another flow. The dead worker would have sent this reply
 * with the run's final status; without it the caller waits until its own
 * timeout.
 */
async function replyToWaitingCaller(
  { runId, synchronousHandlerId, progressUpdateType }: FailedOneTimeJobData,
  jobContext: JobLogContext,
): Promise<void> {
  if (
    isNil(synchronousHandlerId) ||
    isNil(progressUpdateType) ||
    !PROGRESS_UPDATES_WITH_A_WAITING_CALLER.has(progressUpdateType)
  ) {
    return;
  }

  try {
    await webhookResponseWatcher.publish(
      runId,
      synchronousHandlerId,
      INTERNAL_ERROR_WEBHOOK_RESPONSE,
    );
  } catch (error) {
    // The run is ended either way; the caller falls back to its own timeout.
    logger.warn('Failed to reply to the caller waiting for an ended run', {
      ...jobContext,
      error,
    });
  }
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
