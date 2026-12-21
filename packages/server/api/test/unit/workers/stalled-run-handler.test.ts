import { FlowRunStatus } from '@openops/shared';
import { flowRunService } from '../../../src/app/flows/flow-run/flow-run-service';
import {
  FAILED_ONE_TIME_JOB_SWEEP_INTERVAL_MS,
  handleFailedOneTimeJobs,
  startFailedOneTimeJobSweep,
  WORKER_LOST_REASON,
} from '../../../src/app/workers/redis/stalled-run-handler';

const releaseLock = jest.fn();
const acquireLock = jest.fn();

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
  data: { runId: string; projectId: string };
  failedReason: string;
  isFailed: jest.Mock;
  remove: jest.Mock;
};

function failedJob(overrides: Partial<FailedJob> = {}): FailedJob {
  return {
    id: 'job-1',
    data: { runId: 'run-1', projectId: 'project-1' },
    failedReason: STALLED_REASON,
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

function runWithStatus(status: FlowRunStatus): void {
  (flowRunService.getOneOrThrow as jest.Mock).mockResolvedValue({
    id: 'run-1',
    status,
    tasks: 3,
    tags: ['campaign'],
    duration: 15000,
  });
}

describe('handleFailedOneTimeJobs', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    acquireLock.mockResolvedValue({ release: releaseLock });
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
