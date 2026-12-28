// Runs one task at a time in each repo, because two gits can't write to it at once
export class WriteQueue {
  // The end of the last task of each repo
  private tails = new Map<string, Promise<void>>();

  run<T>(id: string, task: () => Promise<T>): Promise<T> {
    const result = this.idle(id).then(task);
    // A failure doesn't stop the next task
    const tail: Promise<void> = result.then(() => {}, () => {}).then(() => {
      if (this.tails.get(id) === tail) {
        this.tails.delete(id);
      }
    });
    this.tails.set(id, tail);

    return result;
  }

  // Ends when the tasks queued until now have ended
  idle(id: string): Promise<void> {
    return this.tails.get(id) ?? Promise.resolve();
  }

  // Ends when there are no tasks in any repo, also the ones queued while waiting
  async allIdle(): Promise<void> {
    while (this.tails.size > 0) {
      await Promise.all(this.tails.values());
    }
  }
}
