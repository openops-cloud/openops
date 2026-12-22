import { logger } from '@openops/server-shared';
import {
  ApplicationError,
  ErrorCode,
  FlowRunStatus,
  ProgressUpdateType,
} from '@openops/shared';
import { StatusCodes } from 'http-status-codes';
import { flowRunService } from '../../../src/app/flows/flow-run/flow-run-service';
import {
  FAILED_ONE_TIME_JOB_SWEEP_INTERVAL_MS,
  handleFailedOneTimeJobs,
  startFailedOneTimeJobSweep,
  WORKER_LOST_REASON,
} from '../../../src/app/workers/redis/stalled-run-handler';

const releaseLock = jest.fn();
const acquireLock = jest.fn();
const publishWebhookResponse = jest.fn();

jest.mock('../../../src/app/workers/helper/webhook-response-watcher', () => ({
  webhookResponseWatcher: {
    publish: (...args: unknown[]): unknown => publishWebhookResponse(...args),
  },
}));

jest.mock('@openops/server-shared', () => ({
  ...jest.requireActual('@openops/server-shared'),
  distributedLock: {
    acquireLock: (...args: unknown[]): unknown => acquireLock(...args),
  },
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('../../../src/app/flows/flow-run/flow-run-service', () => ({
  flowRunService: {
    getOneOrThrow: jest.fn(),
    updateStatus: jest.fn(),
  },
}));

const STALLED_REASON = 'job stalled more than allowable limit';

type FailedJob = {
  id: string;
  data: {
    runId: string;
    projectId: string;
    synchronousHandlerId?: string | null;
    progressUpdateType?: ProgressUpdateType;
  };
  failedReason: string;
  processedOn?: number;
  isFailed: jest.Mock;
  remove: jest.Mock;
};

const JOB_HANDED_OUT_AT = Date.parse('2026-12-22T10:00:00.000Z');

function secondsAfterHandOut(seconds: number): string {
  return new Date(JOB_HANDED_OUT_AT + seconds * 1000).toISOString();
}

function failedJob(overrides: Partial<FailedJob> = {}): FailedJob {
  return {
    id: 'job-1',
    data: { runId: 'run-1', projectId: 'project-1' },
    failedReason: STALLED_REASON,
    processedOn: JOB_HANDED_OUT_AT,
    isFailed: jest.fn().mockResolvedValue(true),
    remove: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function queueWith(...jobs: FailedJob[]): {
  getFailed: jest.Mock;
  getJob: jest.Mock;
} {
  return {
    getFailed: jest.fn().mockResolvedValue(jobs),
    getJob: jest
      .fn()
      .mockImplementation(async (id: string) =>
        jobs.find((job) => job.id === id),
      ),
  };
}

function runWithStatus(status: FlowRunStatus, finishTime?: string): void {
  (flowRunService.getOneOrThrow as jest.Mock).mockResolvedValue({
    id: 'run-1',
    status,
    finishTime,
    tasks: 3,
    tags: ['campaign'],
    duration: 15000,
  });
}

describe('handleFailedOneTimeJobs', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    acquireLock.mockResolvedValue({ release: releaseLock });
    publishWebhookResponse.mockResolvedValue(undefined);
    (flowRunService.updateStatus as jest.Mock).mockResolvedValue({
      id: 'run-1',
    });
    runWithStatus(FlowRunStatus.RUNNING);
  });

  it.each([FlowRunStatus.RUNNING, FlowRunStatus.SCHEDULED])(
    'ends a %s run with an internal error when its job stalled, keeping its tasks, tags and duration',
    async (status) => {
      runWithStatus(status);
      const job = failedJob();

      await handleFailedOneTimeJobs(queueWith(job));

      expect(flowRunService.getOneOrThrow).toHaveBeenCalledWith({
        id: 'run-1',
        projectId: 'project-1',
      });
      expect(flowRunService.updateStatus).toHaveBeenCalledTimes(1);
      expect(flowRunService.updateStatus).toHaveBeenCalledWith({
        flowRunId: 'run-1',
        projectId: 'project-1',
        status: FlowRunStatus.INTERNAL_ERROR,
        terminationReason: WORKER_LOST_REASON,
        executionState: null,
        tasks: 3,
        tags: ['campaign'],
        duration: 15000,
      });
      expect(job.remove).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    FlowRunStatus.PAUSED,
    FlowRunStatus.SUCCEEDED,
    FlowRunStatus.FAILED,
    FlowRunStatus.STOPPED,
    FlowRunStatus.TIMEOUT,
    FlowRunStatus.INTERNAL_ERROR,
  ])(
    'leaves a %s run as it is and only removes its stalled job',
    async (status) => {
      runWithStatus(status);
      const job = failedJob();

      await handleFailedOneTimeJobs(queueWith(job));

      expect(flowRunService.updateStatus).not.toHaveBeenCalled();
      expect(job.remove).toHaveBeenCalledTimes(1);
    },
  );

  describe('a caller waiting for the run on the synchronous webhook', () => {
    function syncJob(
      progressUpdateType: ProgressUpdateType,
      synchronousHandlerId: string | null = 'app-instance-1',
    ): FailedJob {
      return failedJob({
        data: {
          runId: 'run-1',
          projectId: 'project-1',
          synchronousHandlerId,
          progressUpdateType,
        },
      });
    }

    it.each([
      ProgressUpdateType.WEBHOOK_RESPONSE,
      ProgressUpdateType.WEBHOOK_RESPONSE_ON_PAUSE,
    ])(
      'gets the internal error reply once the run is ended (%s)',
      async (progressUpdateType) => {
        const job = syncJob(progressUpdateType);

        await handleFailedOneTimeJobs(queueWith(job));

        expect(publishWebhookResponse).toHaveBeenCalledTimes(1);
        expect(publishWebhookResponse).toHaveBeenCalledWith(
          'run-1',
          'app-instance-1',
          {
            status: StatusCodes.INTERNAL_SERVER_ERROR,
            body: { message: 'An internal error has occurred' },
            headers: {},
          },
        );
        const updateOrder = (flowRunService.updateStatus as jest.Mock).mock
          .invocationCallOrder[0];
        const publishOrder = publishWebhookResponse.mock.invocationCallOrder[0];
        expect(updateOrder).toBeLessThan(publishOrder);
        expect(publishOrder).toBeLessThan(
          job.remove.mock.invocationCallOrder[0],
        );
      },
    );

    it.each([ProgressUpdateType.NONE, ProgressUpdateType.TEST_FLOW])(
      'gets no reply for a run that sends none when it ends (%s)',
      async (progressUpdateType) => {
        await handleFailedOneTimeJobs(queueWith(syncJob(progressUpdateType)));

        expect(flowRunService.updateStatus).toHaveBeenCalledTimes(1);
        expect(publishWebhookResponse).not.toHaveBeenCalled();
      },
    );

    it('gets no reply when no app instance is holding a request for the run', async () => {
      await handleFailedOneTimeJobs(
        queueWith(syncJob(ProgressUpdateType.WEBHOOK_RESPONSE, null)),
      );

      expect(publishWebhookResponse).not.toHaveBeenCalled();
    });

    it.each([FlowRunStatus.PAUSED, FlowRunStatus.SUCCEEDED])(
      'gets no reply from here when the run was left %s',
      async (status) => {
        runWithStatus(status);

        await handleFailedOneTimeJobs(
          queueWith(syncJob(ProgressUpdateType.WEBHOOK_RESPONSE)),
        );

        expect(publishWebhookResponse).not.toHaveBeenCalled();
      },
    );

    it('gets no reply when the run reached a final state before it could be ended here', async () => {
      (flowRunService.updateStatus as jest.Mock).mockResolvedValue(undefined);

      await handleFailedOneTimeJobs(
        queueWith(syncJob(ProgressUpdateType.WEBHOOK_RESPONSE)),
      );

      expect(publishWebhookResponse).not.toHaveBeenCalled();
    });

    it('does not keep the job when the reply cannot be sent', async () => {
      publishWebhookResponse.mockRejectedValueOnce(new Error('redis down'));
      const job = syncJob(ProgressUpdateType.WEBHOOK_RESPONSE);

      await expect(
        handleFailedOneTimeJobs(queueWith(job)),
      ).resolves.toBeUndefined();

      expect(job.remove).toHaveBeenCalledTimes(1);
    });
  });

  describe('a run that paused and was resumed after the stalled job was handed out', () => {
    it.each([FlowRunStatus.RUNNING, FlowRunStatus.SCHEDULED])(
      'is left %s, because the job is from the execution that paused it and a later one runs it now',
      async (status) => {
        runWithStatus(status, secondsAfterHandOut(6));
        const job = failedJob({
          data: {
            runId: 'run-1',
            projectId: 'project-1',
            synchronousHandlerId: 'app-instance-1',
            progressUpdateType: ProgressUpdateType.WEBHOOK_RESPONSE,
          },
        });

        await handleFailedOneTimeJobs(queueWith(job));

        expect(flowRunService.updateStatus).not.toHaveBeenCalled();
        expect(publishWebhookResponse).not.toHaveBeenCalled();
        expect(job.remove).toHaveBeenCalledTimes(1);
      },
    );

    it('is ended when the stalled job is the execution that resumed it', async () => {
      // The run paused before this job was handed out, so this job is the
      // resume and nothing has reported for the run since.
      runWithStatus(FlowRunStatus.RUNNING, secondsAfterHandOut(-20));
      const job = failedJob();

      await handleFailedOneTimeJobs(queueWith(job));

      expect(flowRunService.updateStatus).toHaveBeenCalledTimes(1);
      expect(flowRunService.updateStatus).toHaveBeenCalledWith(
        expect.objectContaining({
          flowRunId: 'run-1',
          status: FlowRunStatus.INTERNAL_ERROR,
        }),
      );
      expect(job.remove).toHaveBeenCalledTimes(1);
    });

    it('is ended when the queue does not say when the stalled job was handed out', async () => {
      runWithStatus(FlowRunStatus.RUNNING, secondsAfterHandOut(6));
      const job = failedJob({ processedOn: undefined });

      await handleFailedOneTimeJobs(queueWith(job));

      expect(flowRunService.updateStatus).toHaveBeenCalledTimes(1);
    });
  });

  it('removes a stalled job whose run no longer exists, such as the run of a deleted flow', async () => {
    (flowRunService.getOneOrThrow as jest.Mock).mockRejectedValue(
      new ApplicationError({
        code: ErrorCode.FLOW_RUN_NOT_FOUND,
        params: { id: 'run-1' },
      }),
    );
    const job = failedJob({
      data: {
        runId: 'run-1',
        projectId: 'project-1',
        synchronousHandlerId: 'app-instance-1',
        progressUpdateType: ProgressUpdateType.WEBHOOK_RESPONSE,
      },
    });

    await handleFailedOneTimeJobs(queueWith(job));

    expect(flowRunService.updateStatus).not.toHaveBeenCalled();
    expect(publishWebhookResponse).not.toHaveBeenCalled();
    expect(job.remove).toHaveBeenCalledTimes(1);
  });

  it('keeps the job for the next sweep when its run cannot be read for another reason', async () => {
    (flowRunService.getOneOrThrow as jest.Mock).mockRejectedValue(
      new Error('db down'),
    );
    const job = failedJob();

    await handleFailedOneTimeJobs(queueWith(job));

    expect(job.remove).not.toHaveBeenCalled();
  });

  it('removes a job that failed for another reason without touching its run', async () => {
    const job = failedJob({ failedReason: 'engine crashed' });

    await handleFailedOneTimeJobs(queueWith(job));

    expect(flowRunService.getOneOrThrow).not.toHaveBeenCalled();
    expect(flowRunService.updateStatus).not.toHaveBeenCalled();
    expect(job.remove).toHaveBeenCalledTimes(1);
  });

  it('handles each job under its own lock and releases the lock', async () => {
    const job = failedJob();

    await handleFailedOneTimeJobs(queueWith(job));

    expect(acquireLock).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'failedOneTimeJob:job-1' }),
    );
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });

  it('does nothing when another app instance has already removed the job', async () => {
    const job = failedJob();
    const queue = queueWith(job);
    queue.getJob.mockResolvedValue(undefined);

    await handleFailedOneTimeJobs(queue);

    expect(flowRunService.updateStatus).not.toHaveBeenCalled();
    expect(job.remove).not.toHaveBeenCalled();
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });

  it('leaves a new job alone that was queued under the same id in the meantime', async () => {
    const job = failedJob();
    const queue = queueWith(job);
    const requeued = failedJob({
      isFailed: jest.fn().mockResolvedValue(false),
    });
    queue.getJob.mockResolvedValue(requeued);

    await handleFailedOneTimeJobs(queue);

    expect(flowRunService.updateStatus).not.toHaveBeenCalled();
    expect(requeued.remove).not.toHaveBeenCalled();
  });

  it('keeps the job for the next sweep when ending its run fails', async () => {
    (flowRunService.updateStatus as jest.Mock).mockRejectedValueOnce(
      new Error('db down'),
    );
    const job = failedJob();

    await expect(
      handleFailedOneTimeJobs(queueWith(job)),
    ).resolves.toBeUndefined();

    expect(job.remove).not.toHaveBeenCalled();
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });

  it('goes on with the other jobs when one of them cannot be handled', async () => {
    (flowRunService.updateStatus as jest.Mock).mockRejectedValueOnce(
      new Error('db down'),
    );
    const first = failedJob({ id: 'job-1' });
    const second = failedJob({
      id: 'job-2',
      data: { runId: 'run-2', projectId: 'project-1' },
    });

    await handleFailedOneTimeJobs(queueWith(first, second));

    expect(first.remove).not.toHaveBeenCalled();
    expect(second.remove).toHaveBeenCalledTimes(1);
    expect(flowRunService.updateStatus).toHaveBeenCalledTimes(2);
  });
});

describe('what the sweep logs', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    acquireLock.mockResolvedValue({ release: releaseLock });
    publishWebhookResponse.mockResolvedValue(undefined);
    (flowRunService.updateStatus as jest.Mock).mockResolvedValue({
      id: 'run-1',
    });
  });

  it('says which run it ends and for which job, under the field names other run logs use', async () => {
    runWithStatus(FlowRunStatus.RUNNING);

    await handleFailedOneTimeJobs(queueWith(failedJob()));

    expect(logger.warn).toHaveBeenCalledWith(
      'Ending a run whose worker stopped renewing the job lease',
      {
        flowRunId: 'run-1',
        projectId: 'project-1',
        jobId: 'job-1',
        status: FlowRunStatus.RUNNING,
        jobHandedOutAt: new Date(JOB_HANDED_OUT_AT).toISOString(),
      },
    );
  });

  it('says so when it removes the stalled job of a run it does not end', async () => {
    runWithStatus(FlowRunStatus.PAUSED);

    await handleFailedOneTimeJobs(queueWith(failedJob()));

    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      'Removing the stalled job of a run that is paused or finished',
      {
        flowRunId: 'run-1',
        projectId: 'project-1',
        jobId: 'job-1',
        status: FlowRunStatus.PAUSED,
      },
    );
  });

  it('says so when it removes a job that failed without stalling', async () => {
    await handleFailedOneTimeJobs(
      queueWith(failedJob({ failedReason: 'engine crashed' })),
    );

    expect(logger.info).toHaveBeenCalledWith(
      'Removing a failed one-time job that did not stall',
      {
        flowRunId: 'run-1',
        projectId: 'project-1',
        jobId: 'job-1',
        failedReason: 'engine crashed',
      },
    );
  });
});

describe('startFailedOneTimeJobSweep', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    acquireLock.mockResolvedValue({ release: releaseLock });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('looks for failed one-time jobs on every interval until stopped', async () => {
    const queue = queueWith();
    const stop = startFailedOneTimeJobSweep(queue);

    await jest.advanceTimersByTimeAsync(
      FAILED_ONE_TIME_JOB_SWEEP_INTERVAL_MS * 3,
    );
    expect(queue.getFailed).toHaveBeenCalledTimes(3);

    stop();
    await jest.advanceTimersByTimeAsync(
      FAILED_ONE_TIME_JOB_SWEEP_INTERVAL_MS * 3,
    );
    expect(queue.getFailed).toHaveBeenCalledTimes(3);
  });

  it('does not start a sweep while the previous one is still running', async () => {
    const queue = queueWith();
    let finishFirstSweep: (jobs: FailedJob[]) => void = () => undefined;
    queue.getFailed.mockReturnValueOnce(
      new Promise<FailedJob[]>((resolve) => {
        finishFirstSweep = resolve;
      }),
    );
    const stop = startFailedOneTimeJobSweep(queue);

    await jest.advanceTimersByTimeAsync(
      FAILED_ONE_TIME_JOB_SWEEP_INTERVAL_MS * 3,
    );
    expect(queue.getFailed).toHaveBeenCalledTimes(1);

    finishFirstSweep([]);
    await jest.advanceTimersByTimeAsync(FAILED_ONE_TIME_JOB_SWEEP_INTERVAL_MS);
    expect(queue.getFailed).toHaveBeenCalledTimes(2);

    stop();
  });

  it('keeps sweeping after a sweep fails', async () => {
    const queue = queueWith();
    queue.getFailed.mockRejectedValueOnce(new Error('redis down'));
    const stop = startFailedOneTimeJobSweep(queue);

    await jest.advanceTimersByTimeAsync(
      FAILED_ONE_TIME_JOB_SWEEP_INTERVAL_MS * 2,
    );
    expect(queue.getFailed).toHaveBeenCalledTimes(2);

    stop();
  });
});
