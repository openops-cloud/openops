import {
  EngineHttpResponse,
  EngineOperationType,
  ProgressUpdateType,
} from '@openops/shared';
import { Static, Type } from '@sinclair/typebox';
import { system } from '../system/system';
import { SharedSystemProp } from '../system/system-prop';
import { DelayedJobData, JobData } from './job-data';

export enum JobType {
  WEBHOOK = 'WEBHOOK',
  ONE_TIME = 'ONE_TIME',
  REPEATING = 'REPEATING',
  DELAYED = 'DELAYED',
}

export enum JobStatus {
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
}

export enum QueueName {
  WEBHOOK = 'webhookJobs',
  ONE_TIME = 'oneTimeJobs',
  SCHEDULED = 'repeatableJobs',
}

export const PollJobRequest = Type.Object({
  queueName: Type.Enum(QueueName),
});

export type PollJobRequest = Static<typeof PollJobRequest>;

export const UpdateJobRequest = Type.Object({
  queueName: Type.Enum(QueueName),
  status: Type.Enum(JobStatus),
  message: Type.Optional(Type.String()),
});
export type UpdateJobRequest = Static<typeof UpdateJobRequest>;

// While a worker runs a one-time job, it keeps the job's lock in Redis as a
// lease that it renews. When the worker dies the renewals stop, the lease
// lapses and BullMQ fails the job, so its run is ended within about two minutes
// instead of staying RUNNING. A live worker can miss renewals for up to 50
// seconds, for example while Redis fails over, before it loses the lease.
export const ONE_TIME_JOB_LEASE_MS = 60_000;
export const ONE_TIME_JOB_LEASE_RENEW_INTERVAL_MS = 10_000;

export const UpdateFailureCountRequest = Type.Union([
  Type.Object({
    flowId: Type.String(),
    projectId: Type.String(),
    success: Type.Literal(true),
  }),
  Type.Object({
    flowId: Type.String(),
    projectId: Type.String(),
    success: Type.Literal(false),
    flowVersionId: Type.String(),
    reason: Type.String(),
    errorMessage: Type.String(),
    triggerInput: Type.Optional(Type.Unknown()),
  }),
]);

export type UpdateFailureCountRequest = Static<
  typeof UpdateFailureCountRequest
>;

export const QueueJob = Type.Object({
  id: Type.String(),
  data: JobData,
  engineToken: Type.String(),
  // The token that holds the job's lock in the queue. The worker needs it to
  // renew the lease of a one-time job. An older API does not send it.
  queueToken: Type.Optional(Type.String()),
});

export type QueueJob = Static<typeof QueueJob>;

export const DeleteWebhookSimulationRequest = Type.Object({
  flowId: Type.String(),
  projectId: Type.String(),
});
export type DeleteWebhookSimulationRequest = Static<
  typeof DeleteWebhookSimulationRequest
>;

export const SendWebhookUpdateRequest = Type.Object({
  workerServerId: Type.String(),
  executionCorrelationId: Type.String(),
  response: EngineHttpResponse,
});
export type SendWebhookUpdateRequest = Static<typeof SendWebhookUpdateRequest>;

export const SavePayloadRequest = Type.Object({
  flowId: Type.String(),
  projectId: Type.String(),
  payloads: Type.Array(Type.Unknown()),
});
export type SavePayloadRequest = Static<typeof SavePayloadRequest>;

const SubmitPayloadBase = {
  flowVersionId: Type.String(),
  projectId: Type.String(),
  progressUpdateType: Type.Enum(ProgressUpdateType),
  synchronousHandlerId: Type.Optional(Type.String()),
};

export const SubmitPayloadsRequest = Type.Object({
  ...SubmitPayloadBase,
  payloads: Type.Array(Type.Unknown()),
});

export type SubmitPayloadsRequest = Static<typeof SubmitPayloadsRequest>;

export const SubmitPayloadRequest = Type.Object({
  ...SubmitPayloadBase,
  executionCorrelationId: Type.String(),
  payload: Type.Unknown(),
});

export type SubmitPayloadRequest = Static<typeof SubmitPayloadRequest>;

export const GetRunForWorkerRequest = Type.Object({
  runId: Type.String(),
});
export type GetRunForWorkerRequest = Static<typeof GetRunForWorkerRequest>;

export const ResumeRunRequest = DelayedJobData;
export type ResumeRunRequest = Static<typeof ResumeRunRequest>;

export const flowTimeoutSandbox =
  system.getNumber(SharedSystemProp.FLOW_TIMEOUT_SECONDS) ?? 600;
export const triggerTimeoutSandbox =
  system.getNumber(SharedSystemProp.TRIGGER_TIMEOUT_SECONDS) ?? 120;

export function getEngineTimeout(operationType: EngineOperationType): number {
  switch (operationType) {
    case EngineOperationType.EXECUTE_STEP:
    case EngineOperationType.EXECUTE_FLOW:
      return flowTimeoutSandbox;
    case EngineOperationType.EXECUTE_PROPERTY:
    case EngineOperationType.EXECUTE_VALIDATE_AUTH:
    case EngineOperationType.EXTRACT_BLOCK_METADATA:
    case EngineOperationType.EXECUTE_TRIGGER_HOOK:
    case EngineOperationType.RESOLVE_VARIABLE:
      return triggerTimeoutSandbox;
    default:
      return triggerTimeoutSandbox;
  }
}
