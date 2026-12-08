// 동시에 max개까지만 실행하는 간단한 대기열
export class Semaphore {
  private queue: (() => void)[] = []; private active = 0; private max: number;
  constructor(max: number) { this.max = max; }
  async use<T>(fn: () => Promise<T>): Promise<T> {
    // 자리를 넘겨받는 방식 — 끝난 작업이 다음 대기자에게 자리를 그대로 주어, 새로 온 작업이 끼어들어 상한을 넘지 않는다
    if (this.active >= this.max) await new Promise<void>(r => this.queue.push(r));
    else this.active++;
    try { return await fn(); } finally { const next = this.queue.shift(); if (next) next(); else this.active--; }
  }
}
