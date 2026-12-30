import Redis from 'ioredis';
import RedLock, { ExecutionError, ResourceLockedError } from 'redlock';
import { createRedisClient } from './cache/redis-connection';
import { exceptionHandler } from './exception-handler';
import { logger } from './logger';
import { Lock, memoryLock } from './memory-lock';
import { AppSystemProp, QueueMode, system } from './system';

let redLock: RedLock;
let redisConnection: Redis;
const queueMode = system.getOrThrow<QueueMode>(AppSystemProp.QUEUE_MODE);

export const initializeLock = () => {
  switch (queueMode) {
    case QueueMode.REDIS: {
      redisConnection = createRedisClient();
      redLock = new RedLock([redisConnection], {
        driftFactor: 0.01,
        retryCount: 30,
        retryDelay: 2000,
        retryJitter: 200,
        automaticExtensionThreshold: 500,
      });
      break;
    }
    case QueueMode.MEMORY: {
      break;
    }
  }
};

const acquireRedisLock = async (
  key: string,
  timeout: number,
): Promise<Lock> => {
  try {
    logger.debug(`Acquiring lock for key [${key}]`, { key, timeout });
    const lock = await redLock.acquire([key], timeout, {
      retryCount: Math.ceil(timeout / 2000) * 2,
      retryDelay: 2000,
    });
    logger.info(`Acquired lock for key [${key}]`, { key, timeout });
    return lock;
  } catch (e) {
    exceptionHandler.handle(Object.assign(e as Error, { key, timeout }));
    throw e;
  }
};

type AcquireLockParams = {
  key: string;
  timeout?: number;
};

const acquireLock = async ({
  key,
  timeout = 3000,
}: AcquireLockParams): Promise<Lock> => {
  switch (queueMode) {
    case QueueMode.REDIS:
      return acquireRedisLock(key, timeout);
    case QueueMode.MEMORY:
      return memoryLock.acquire(key, timeout);
    default:
      throw new Error(`Unknown queue mode: ${queueMode}`);
  }
};

// The lock library reports a held lock and a Redis failure with the same
// error; what tells them apart is why each Redis client voted against.
const isHeldByAnother = async (error: unknown): Promise<boolean> => {
  if (!(error instanceof ExecutionError)) {
    return false;
  }
  const attempts = await Promise.all(error.attempts);
  const reasons = attempts.flatMap((attempt) => [
    ...attempt.votesAgainst.values(),
  ]);
  return (
    reasons.length > 0 &&
    reasons.every((reason) => reason instanceof ResourceLockedError)
  );
};

const tryAcquireRedisLock = async (
  key: string,
  timeout: number,
): Promise<Lock | null> => {
  try {
    return await redLock.acquire([key], timeout, { retryCount: 0 });
  } catch (e) {
    if (await isHeldByAnother(e)) {
      return null;
    }
    exceptionHandler.handle(Object.assign(e as Error, { key, timeout }));
    throw e;
  }
};

// Takes the lock if it is free and returns null if it is held; it never
// waits. For work that should be skipped, not queued, while another run of
// it is going. `timeout` is how long the lock lives if it is not released.
const tryAcquireLock = async ({
  key,
  timeout = 3000,
}: AcquireLockParams): Promise<Lock | null> => {
  switch (queueMode) {
    case QueueMode.REDIS:
      return tryAcquireRedisLock(key, timeout);
    case QueueMode.MEMORY:
      return memoryLock.tryAcquire(key);
    default:
      throw new Error(`Unknown queue mode: ${queueMode}`);
  }
};

export const distributedLock = {
  acquireLock,
  tryAcquireLock,
};
