import { memoryLock } from '../src/lib/memory-lock';

describe('memoryLock.tryAcquire', () => {
  it('takes a free lock', async () => {
    const lock = await memoryLock.tryAcquire('try-free');

    expect(lock).not.toBeNull();
    await lock?.release();
  });

  it('returns null without waiting while the lock is held', async () => {
    const held = await memoryLock.tryAcquire('try-held');

    expect(await memoryLock.tryAcquire('try-held')).toBeNull();

    await held?.release();
  });

  it('takes the lock again once it was released', async () => {
    const first = await memoryLock.tryAcquire('try-released');
    await first?.release();

    const second = await memoryLock.tryAcquire('try-released');

    expect(second).not.toBeNull();
    await second?.release();
  });

  it('returns null while a waiting acquire holds the same key', async () => {
    const held = await memoryLock.acquire('try-shared', 1000);

    expect(await memoryLock.tryAcquire('try-shared')).toBeNull();

    await held.release();
  });
});
