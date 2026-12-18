/** Optional comfort effect: bounded and temporary, never driven by damage percentages. */
export class CameraMotion {
  private remaining = 0;
  private strength = 0;
  private phase = 0;
  private cooldown = 0;
  readonly offset = { x: 0, y: 0 };

  impact(intensity: number): void {
    if (this.cooldown > 0 || !Number.isFinite(intensity) || intensity < 0.2) return;
    this.strength = Math.min(1, intensity);
    this.remaining = 0.22;
    this.cooldown = 0.45;
  }

  update(dt: number, enabled: boolean, speed: number, kerb: number, offTrack: boolean): void {
    if (!enabled) {
      this.reset();
      return;
    }
    dt = Math.max(0, Math.min(0.05, dt));
    this.remaining = Math.max(0, this.remaining - dt);
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.phase += dt;
    const moving = Math.max(0, Math.min(1, (Math.abs(speed) - 1) / 12));
    const road = moving * (Math.min(1, Math.max(0, kerb)) * 0.0025 + (offTrack ? 0.0015 : 0));
    const impact = 0.006 * this.strength * (this.remaining / 0.22) ** 2;
    const amplitude = Math.min(0.008, road + impact);
    this.offset.x = Math.sin(this.phase * 32) * amplitude;
    this.offset.y = Math.sin(this.phase * 39) * amplitude * 0.6;
  }

  reset(): void {
    this.remaining = this.strength = this.phase = this.cooldown = 0;
    this.offset.x = this.offset.y = 0;
  }
}