import { createRedisClient, logger } from '@openops/server-shared';
import { isNil, spreadIfDefined } from '@openops/shared';
import { Job, JobsOptions, Queue, Worker } from 'bullmq';
import dayjs from 'dayjs';
import {
  JobSchedule,
  SystemJobData,
  SystemJobDefinition,
  SystemJobName,
  SystemJobSchedule,
} from './common';
import { systemJobHandlers } from './job-handlers';

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const SYSTEM_JOB_QUEUE = 'system-job-queue';

export let systemJobsQueue: Queue<SystemJobData, unknown, SystemJobName>;
let systemJobWorker: Worker<SystemJobData, unknown, SystemJobName>;

export const redisSystemJobSchedulerService: SystemJobSchedule = {
  async init(): Promise<void> {
    systemJobsQueue = new Queue(SYSTEM_JOB_QUEUE, {
      connection: createRedisClient(),
      defaultJobOptions: {
        attempts: 10,
        backoff: {
          type: 'exponential',
          delay: FIFTEEN_MINUTES,
        },
      },
    });

    systemJobWorker = new Worker(
      SYSTEM_JOB_QUEUE,
      async (job) => {
        logger.debug(`Executing system job (${job.name})`);

        const jobHandler = systemJobHandlers.getJobHandler(job.name);

        await jobHandler(job.data);
      },
      {
        connection: createRedisClient(),
        concurrency: 1,
      },
    );

    await Promise.all([
      systemJobsQueue.waitUntilReady(),
      systemJobWorker.waitUntilReady(),
    ]);
  },

  async upsertJob({ job, schedule }): Promise<void> {
    const previousJob = await getJobByNameAndJobId(job.name, job.jobId);
    if (previousJob && previousJob.id) {
      logger.info('Remove old system job before upsert', {
        jobId: previousJob.id,
        jobName: previousJob.name,
      });

      if (schedule.type === 'repeated' && previousJob.repeatJobKey) {
        await systemJobsQueue.removeRepeatableByKey(previousJob.repeatJobKey);
      } else {
        await this.removeJob(previousJob.id);
      }
    }

    logger.info('Adding system job to queue', {
      jobName: job.name,
    });

    await addJobToQueue({
      job,
      schedule,
    });
  },

  async removeJob(jobId: string): Promise<void> {
    const job = await systemJobsQueue.getJob(jobId);
    await job?.remove();
  },

  async close(): Promise<void> {
    if (isNil(systemJobsQueue)) {
      return;
    }

    await Promise.all([systemJobWorker.close(), systemJobsQueue.close()]);
  },
};

const addJobToQueue = async <T extends SystemJobName>({
  job,
  schedule,
}: AddJobToQueueParams<T>): Promise<void> => {
  const jobOptions = configureJobOptions({
    schedule,
    jobId: job.jobId,
    discardFinishedRuns: job.discardFinishedRuns,
  });
  await systemJobsQueue.add(job.name, job.data, jobOptions);
};

const configureJobOptions = ({
  schedule,
  jobId,
  discardFinishedRuns,
}: {
  schedule: JobSchedule;
  jobId?: string;
  discardFinishedRuns?: boolean;
}): JobsOptions => {
  const config: JobsOptions = {};

  switch (schedule.type) {
    case 'one-time': {
      const now = dayjs();
      config.delay = schedule.date.diff(now, 'milliseconds');
      break;
    }
    case 'repeated': {
      config.repeat = {
        pattern: schedule.cron,
        tz: 'UTC',
      };
      break;
    }
  }

  return {
    ...config,
    ...spreadIfDefined('jobId', jobId),
    ...(discardFinishedRuns
      ? { removeOnComplete: true, removeOnFail: true }
      : {}),
  };
};

const getJobByNameAndJobId = async <T extends SystemJobName>(
  name: T,
  jobId?: string,
): Promise<SystemJob<T> | undefined> => {
  const allSystemJobs = await systemJobsQueue.getJobs();
  return allSystemJobs.find((job) =>
    jobId ? job.name === name && job.id === jobId : job.name === name,
  ) as SystemJob<T> | undefined;
};

type SystemJob<T extends SystemJobName> = Job<SystemJobData<T>, unknown>;

type AddJobToQueueParams<T extends SystemJobName> = {
  job: SystemJobDefinition<T>;
  schedule: JobSchedule;
};
