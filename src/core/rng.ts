/** Deterministic seedable pseudo-random number generator (Mulberry32). */
export class SeededRng {
  private state: number;

  constructor(seed: number) {
    // Normalize seed to a non-zero 32-bit state so seed=0 remains well-mixed.
    this.state = seed >>> 0 || 0x6d2b79f5;
  }

  /** Returns a float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns an integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    if (max <= min) return min;
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** Returns a float in [min, max). */
  range(min: number, max: number): number {
    if (max <= min) return min;
    return min + this.next() * (max - min);
  }

  /** Returns a shuffled copy of the input items. */
  shuffle<T>(items: readonly T[]): T[] {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const current = copy[i]!;
      copy[i] = copy[j]!;
      copy[j] = current;
    }
    return copy;
  }
}
