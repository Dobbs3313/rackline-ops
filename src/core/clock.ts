/** Tracks simulated elapsed seconds. */
export class SimClock {
  private seconds = 0;

  get now(): number {
    return this.seconds;
  }

  advance(deltaSeconds: number): number {
    if (deltaSeconds <= 0 || !Number.isFinite(deltaSeconds)) {
      return this.seconds;
    }
    this.seconds += deltaSeconds;
    return this.seconds;
  }

  reset(): void {
    this.seconds = 0;
  }
}

/** Formats simulated seconds as MM:SS or H:MM:SS for display captions. */
export function formatSimDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}
