// How many calls of one program run at once. A trial run waits for the next free place, ahead of the whole batch.
export class Pool {
  private busy = 0;
  private readonly first: (() => void)[] = [];
  private readonly later: (() => void)[] = [];

  constructor(private readonly size: number) {}

  async run<T>(ahead: boolean, task: () => Promise<T>): Promise<T> {
    // A place freed is handed straight to the next in line, so that nothing that arrives later can take it first.
    if (this.busy < this.size) this.busy++;
    else await new Promise<void>((resolve) => (ahead ? this.first : this.later).push(resolve));
    try {
      return await task();
    } finally {
      const next = this.first.shift() ?? this.later.shift();
      if (next) next();
      else this.busy--;
    }
  }
}
