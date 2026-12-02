import { E_TIMEOUT, Mutex, MutexInterface, withTimeout } from 'async-mutex';

const memoryLocks = new Map<string, MutexLockWrapper>();
class MutexLockWrapper {
  private lock: MutexInterface;

  constructor(timeout?: number) {
    if (timeout) {
      this.lock = withTimeout(new Mutex(), timeout);
    } else {
      this.lock = new Mutex();
    }
  }

  async acquire(): Promise<void> {
    await this.lock.acquire();
  }

  async release(): Promise<void> {
    this.lock.release();
  }

  isLocked(): boolean {
    return this.lock.isLocked();
  }
}

export const memoryLock = {
  acquire: async (key: string, timeout?: number): Promise<Lock> => {
    let lock = memoryLocks.get(key);
    if (!lock) {
      lock = new MutexLockWrapper(timeout);
      memoryLocks.set(key, lock);
    }
    await lock.acquire();
    return lock;
  },
  // Takes the lock only if it is free; never waits.
  tryAcquire: async (key: string): Promise<Lock | null> => {
    let lock = memoryLocks.get(key);
    if (!lock) {
      lock = new MutexLockWrapper();
      memoryLocks.set(key, lock);
    }
    if (lock.isLocked()) {
      return null;
    }
    await lock.acquire();
    return lock;
  },
  delete: (key: string): void => {
    memoryLocks.delete(key);
  },
  isTimeoutError: (e: unknown): boolean => {
    return e === E_TIMEOUT;
  },
};

export type Lock = {
  release(): Promise<unknown>;
};
