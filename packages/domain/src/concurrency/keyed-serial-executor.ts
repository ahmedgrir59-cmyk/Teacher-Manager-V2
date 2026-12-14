/**
 * REUSE from class-management-platform v1.9.0
 * donor: apps/api/src/common/concurrency/keyed-serial-executor.ts
 * donor SHA-256: 95036C0CD8F02D97CED1A41AB531219A69226C4DE334C428EBA54A1184976CE1
 */
export class KeyedSerialExecutor {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.tails.set(key, tail);

    await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    }
  }
}
