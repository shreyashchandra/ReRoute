/**
 * Sliding-window limiter, one per TMS key (the TMS limits per key, 30 req/min).
 * Callers queue by priority: write-backs (0) jump ahead of conversation reads (1)
 * and polling (2), so a customer confirmation is never stuck behind a feed crawl.
 */
type Waiter = { priority: number; seq: number; resolve: () => void };

export class RateLimiter {
  private stamps: number[] = [];
  private queue: Waiter[] = [];
  private seq = 0;
  private timer: NodeJS.Timeout | null = null;
  /** When the server tells us to back off (429 Retry-After), nothing goes out before this. */
  private blockedUntil = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly clock: () => number = Date.now,
  ) {}

  acquire(priority = 1): Promise<void> {
    return new Promise((resolve) => {
      this.queue.push({ priority, seq: this.seq++, resolve });
      this.queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
      this.drain();
    });
  }

  /** Server said 429: pause every caller on this key. */
  pauseFor(ms: number) {
    this.blockedUntil = Math.max(this.blockedUntil, this.clock() + ms);
    this.drain();
  }

  private drain() {
    if (this.timer) return;
    const t = this.clock();
    this.stamps = this.stamps.filter((s) => s > t - this.windowMs);
    while (this.queue.length && this.stamps.length < this.limit && t >= this.blockedUntil) {
      this.stamps.push(t);
      this.queue.shift()!.resolve();
    }
    if (!this.queue.length) return;
    const waitWindow = this.stamps.length >= this.limit ? this.stamps[0] + this.windowMs - t : 0;
    const wait = Math.max(waitWindow, this.blockedUntil - t, 5);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.drain();
    }, wait);
  }

  get pending() {
    return this.queue.length;
  }
}

const limiters = new Map<string, RateLimiter>();
export function limiterFor(apiKey: string, limit: number): RateLimiter {
  let l = limiters.get(apiKey);
  if (!l) limiters.set(apiKey, (l = new RateLimiter(limit)));
  return l;
}
