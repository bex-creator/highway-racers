import React, { useMemo } from 'react';
import { Camera, Fuel, Gauge, Pause, Volume2, VolumeX } from 'lucide-react';
import { formatDelta, formatLapTime, racePoints } from '../game/data';
import type { GameSettings, TelemetrySnapshot, WheelTelemetry } from '../game/types';

interface HUDProps {
  t: TelemetrySnapshot;
  settings: GameSettings;
  onPause: () => void;
  onCycleCamera: () => void;
  onToggleMute: () => void;
  lowGraphics: boolean;
  onToggleLowGraphics: () => void;
  onTouchInput: (partial: { throttle?: number; brake?: number; steer?: number }) => void;
}

const CAMERA_LABELS: Record<TelemetrySnapshot['cameraMode'], string> = {
  chase: 'CHASE',
  far: 'CHASE FAR',
  hood: 'HOOD',
  cockpit: 'COCKPIT',
  bumper: 'BUMPER',
};

function tireColor(tempC: number): string {
  if (tempC < 58) return '#38bdf8'; // cool blue
  if (tempC < 96) return '#e2e8f0'; // optimal crisp white
  if (tempC < 114) return '#f59e0b'; // warm amber
  return '#ef4444'; // overheating crimson
}

function dmgColor(val: number): string {
  if (val < 0.08) return 'rgba(255,255,255,0.28)';
  if (val < 0.35) return '#fde047';
  if (val < 0.68) return '#f97316';
  return '#ef4444';
}

function TireCell({ w, label }: { w: WheelTelemetry; label: string }) {
  const hotBrake = Math.min(1, Math.max(0, (w.brakeTempC - 320) / 420));
  const bg = tireColor(w.tempC);
  const wear = Math.min(1, Math.max(0, w.wear));
  return (
    <div className="relative flex flex-col items-center">
      <div
        className="relative w-3.5 h-6 rounded-[3px] border border-white/25 transition-colors duration-150 overflow-hidden"
        style={{
          backgroundColor: bg,
          opacity: 0.72 + Math.min(0.28, w.loadN / 18000),
          boxShadow:
            hotBrake > 0.1
              ? `0 0 ${4 + hotBrake * 8}px rgba(255, 86, 20, ${0.4 + hotBrake * 0.55})`
              : undefined,
        }}
        title={`${label} ${Math.round(w.tempC)}°C · wear ${Math.round(wear * 100)}%`}
      >
        {/* Tread wear creeping up from the contact patch */}
        <div
          className="absolute inset-x-0 bottom-0 bg-[#26262b] transition-[height] duration-500"
          style={{ height: `${Math.round(wear * 100)}%`, opacity: 0.8 }}
        />
      </div>
    </div>
  );
}

const RPM_SEGMENTS = 36;

export const HUD: React.FC<HUDProps> = ({
  t,
  settings,
  onPause,
  onCycleCamera,
  onToggleMute,
  lowGraphics,
  onToggleLowGraphics,
  onTouchInput,
}) => {
  const isMph = settings.units === 'mph';
  const speedVal = Math.round(isMph ? t.speedKmh * 0.621371 : t.speedKmh);
  const rpmRatio = Math.min(1, Math.max(0, t.rpm / t.maxRpm));
  const redlineRatio = t.redlineRpm / t.maxRpm;
  const shiftFlash = rpmRatio >= redlineRatio * 0.965 && t.gear >= 1;

  const gearLabel = t.gear === -1 ? 'R' : t.gear === 0 ? 'N' : String(t.gear);
  const isCountdown = t.phase === 'countdown';
  const speedVignette = Math.min(0.38, Math.max(0, (t.speedKmh - 210) / 360));
  const hintsFaded = t.phase === 'racing' && t.raceElapsed > 9;

  // Build crisp SVG polyline string for circuit minimap
  const mapPath = useMemo(() => {
    if (!t.minimapPoints.length) return '';
    return (
      t.minimapPoints
        .map((pt, i) => `${i === 0 ? 'M' : 'L'}${(pt.x * 100).toFixed(1)},${(pt.y * 100).toFixed(1)}`)
        .join(' ') + ' Z'
    );
  }, [t.minimapPoints]);

  const startPt = t.minimapPoints[0];

  // Compact GT G-force ball showing driver inertia / weight transfer (±2.2G)
  const gDotX = Math.max(-1, Math.min(1, -t.gLat / 2.2)) * 18;
  const gDotY = Math.max(-1, Math.min(1, t.gLong / 2.2)) * 18;

  // Show up to 6 drivers centered smoothly around player
  const visibleStandings = useMemo(() => {
    if (t.standings.length <= 6) return t.standings;
    const pIdx = t.standings.findIndex((s) => s.isPlayer);
    const start = Math.max(0, Math.min(t.standings.length - 6, pIdx - 2));
    return t.standings.slice(start, start + 6);
  }, [t.standings]);

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-3 sm:p-5">
      {/* Subtle peripheral high-speed vignette */}
      {speedVignette > 0.01 && (
        <div
          className="pointer-events-none fixed inset-0 -z-10 transition-opacity duration-150"
          style={{
            opacity: speedVignette,
            background:
              'radial-gradient(ellipse at center, rgba(0,0,0,0) 54%, rgba(0,0,0,0.88) 100%)',
          }}
        />
      )}

      {/* TOP ROW: Position/Standings | Lap Timer & Countdown | Minimap */}
      <div className="flex items-start justify-between gap-3">
        {/* TOP-LEFT: POS / LAP / Compact Standings */}
        <div className="flex flex-col gap-2 min-w-[156px]">
          <div className="gt-glass-soft rounded-md px-3.5 py-2 flex items-baseline gap-4">
            {settings.mode === 'race' && (
              <div className="flex items-baseline gap-1">
                <span className="text-[10px] font-semibold tracking-[0.18em] text-white/55">
                  POS
                </span>
                <span className="font-display text-3xl font-bold leading-none text-white tabular-nums">
                  {t.position}
                </span>
                <span className="font-display text-sm font-medium text-white/50 tabular-nums">
                  /{t.totalDrivers}
                </span>
                <span className="ml-2 text-[10px] font-semibold tracking-[0.14em] text-sky-300/90 tabular-nums">
                  +{racePoints(t.position)} PTS
                </span>
                {settings.difficulty === 'insane' && (
                  <span className="ml-1.5 px-1.5 py-[1px] rounded bg-rose-600/85 text-[8px] font-bold tracking-[0.22em] text-white animate-pulse">
                    INSANE
                  </span>
                )}
              </div>
            )}
            <div className="flex items-baseline gap-1">
              <span className="text-[10px] font-semibold tracking-[0.18em] text-white/55">
                LAP
              </span>
              <span className="font-display text-3xl font-bold leading-none text-white tabular-nums">
                {t.lap}
              </span>
              {t.totalLaps > 0 && (
                <span className="font-display text-sm font-medium text-white/50 tabular-nums">
                  /{t.totalLaps}
                </span>
              )}
            </div>
          </div>

          {settings.mode === 'race' && visibleStandings.length > 1 && (
            <div className="hidden sm:flex flex-col gt-glass-soft rounded-md overflow-hidden py-1">
              {visibleStandings.map((d) => (
                <div
                  key={d.id}
                  className={`flex items-center justify-between gap-3 px-2.5 py-[3px] text-[11px] ${
                    d.isPlayer
                      ? 'bg-rose-600/30 text-white font-semibold border-l-2 border-rose-500'
                      : 'text-white/75 border-l-2 border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono-num w-3 text-right text-white/55">
                      {d.position}
                    </span>
                    <span
                      className="w-1.5 h-3 rounded-[1px] shrink-0"
                      style={{ backgroundColor: d.color }}
                    />
                    <span className="truncate tracking-wide font-display text-xs font-semibold">
                      {d.name}
                    </span>
                  </div>
                  <span className="font-mono-num text-[10px] text-white/60">
                    {d.isPlayer
                      ? ''
                      : d.gapSeconds < 0
                        ? `-${Math.min(99.9, -d.gapSeconds).toFixed(1)}s`
                        : `+${Math.min(99.9, d.gapSeconds).toFixed(1)}s`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* TOP-CENTER: Lap Time / Delta / Countdown Lights / Banners */}
        <div className="flex flex-col items-center gap-2">
          <div className="gt-glass-soft rounded-md px-4 py-1.5 flex flex-col items-center min-w-[196px]">
            <div className="flex items-center gap-2">
              <span className="font-mono-num text-xl sm:text-2xl font-bold tracking-tight text-white leading-tight">
                {formatLapTime(t.currentLapTime)}
              </span>
              {t.penaltySeconds > 0 && (
                <span className="px-1.5 py-[1px] rounded bg-rose-600/90 text-[9px] font-bold tracking-[0.14em] text-white">
                  PEN +{t.penaltySeconds}s
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 text-[10px] font-mono-num text-white/60 mt-0.5">
              <span>
                BEST{' '}
                <strong className="text-white/90 font-semibold">
                  {formatLapTime(t.bestLapTime ?? t.trackRecordTime)}
                </strong>
              </span>
              {t.deltaTime !== null && (
                <span
                  className={`font-bold px-1.5 py-[1px] rounded ${
                    t.deltaTime <= 0
                      ? 'bg-emerald-500/25 text-emerald-300'
                      : 'bg-rose-500/25 text-rose-300'
                  }`}
                >
                  {formatDelta(t.deltaTime)}
                </span>
              )}
            </div>
          </div>

          {/* FIA 5-Pod Starting Lights */}
          {(isCountdown || t.countdownGo) && (
            <div className="mt-4 flex flex-col items-center gap-2.5">
              <div className="gt-glass rounded-xl px-5 py-3 flex items-center gap-3.5 border-white/20">
                {[0, 1, 2, 3, 4].map((i) => {
                  const isLit = !t.countdownGo && i < t.countdownLights;
                  const isGo = t.countdownGo;
                  return (
                    <div
                      key={i}
                      className="flex flex-col gap-1.5 bg-black/80 p-1.5 rounded-md border border-white/10"
                    >
                      {[0, 1].map((bulb) => (
                        <div
                          key={bulb}
                          className="w-5 h-5 sm:w-6 sm:h-6 rounded-full transition-all duration-100"
                          style={{
                            backgroundColor: isGo
                              ? '#10b981'
                              : isLit
                                ? '#ff2432'
                                : '#1f1215',
                            boxShadow: isGo
                              ? '0 0 18px #10b981, inset 0 0 6px #d1fae5'
                              : isLit
                                ? '0 0 20px #ff2432, inset 0 0 6px #fecaca'
                                : 'inset 0 2px 4px rgba(0,0,0,0.9)',
                          }}
                        />
                      ))}
                    </div>
                  );
                })}
              </div>
              {t.countdownGo && (
                <div className="font-display text-4xl font-bold tracking-[0.22em] text-emerald-400 gt-text-shadow animate-banner-in">
                  START
                </div>
              )}
            </div>
          )}

          {/* Wrong Way Alert */}
          {t.wrongWay && (
            <div className="mt-3 gt-glass border-rose-500/70 bg-rose-950/75 px-5 py-1.5 rounded-md font-display text-xl font-bold tracking-[0.2em] text-rose-300 animate-pulse">
              WRONG WAY
            </div>
          )}

          {/* Event Banner (Final Lap / Best Lap / Lap N) */}
          {t.banner && !isCountdown && !t.countdownGo && (
            <div
              key={t.banner.text + (t.banner.sub ?? '')}
              className="mt-3 flex flex-col items-center animate-banner-in"
            >
              <div
                className={`font-display text-3xl sm:text-4xl font-bold tracking-[0.18em] gt-text-shadow ${
                  t.banner.tone === 'gold'
                    ? 'text-amber-300'
                    : t.banner.tone === 'good'
                      ? 'text-emerald-300'
                      : t.banner.tone === 'warn'
                        ? 'text-rose-400'
                        : 'text-white'
                }`}
              >
                {t.banner.text}
              </div>
              {t.banner.sub && (
                <div className="font-mono-num text-xs tracking-[0.22em] text-white/85 gt-text-shadow">
                  {t.banner.sub}
                </div>
              )}
            </div>
          )}
        </div>

        {/* TOP-RIGHT: Minimap + Quick Controls */}
        <div className="flex flex-col items-end gap-2">
          <div className="flex items-center gap-1.5 pointer-events-auto">
            {t.netInfo.role !== 'off' && (
              <div
                className="gt-glass-soft rounded-md px-2.5 py-[7px] text-[10px] font-bold tracking-[0.14em] flex items-center gap-1.5 border border-emerald-400/30 text-emerald-300"
                title={t.netInfo.role === 'host' ? 'You are the simulation host' : 'Link latency to host'}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                {t.netInfo.role === 'host' ? 'HOST' : `${t.netInfo.ping} MS`}
              </div>
            )}
            <button
              onClick={onToggleLowGraphics}
              title="Toggle Low Graphics Mode (faster on slow devices)"
              aria-label="Toggle Low Graphics Mode"
              className={`active:scale-95 transition rounded-md px-2.5 py-[7px] text-[10px] font-bold tracking-[0.14em] flex items-center gap-1.5 cursor-pointer border ${
                lowGraphics
                  ? 'bg-amber-400 text-black border-amber-300 shadow-[0_0_14px_rgba(251,191,36,0.45)]'
                  : 'gt-glass-soft text-white/80 hover:text-white hover:bg-white/15 border-transparent'
              }`}
            >
              <Gauge className="w-4 h-4" />
              <span className="hidden sm:inline">{lowGraphics ? 'LOW GFX' : 'GFX'}</span>
            </button>
            <button
              onClick={onToggleMute}
              className="gt-glass-soft hover:bg-white/15 active:scale-95 transition rounded-md p-2 text-white/80 hover:text-white cursor-pointer"
              aria-label="Toggle Audio"
            >
              {settings.muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
            <button
              onClick={onCycleCamera}
              className="gt-glass-soft hover:bg-white/15 active:scale-95 transition rounded-md px-2.5 py-1.5 text-[10px] font-semibold tracking-[0.14em] text-white/80 hover:text-white flex items-center gap-1.5 cursor-pointer"
              aria-label="Switch Camera"
            >
              <Camera className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{CAMERA_LABELS[t.cameraMode]}</span>
            </button>
            <button
              onClick={onPause}
              className="gt-glass-soft hover:bg-white/15 active:scale-95 transition rounded-md p-2 text-white/80 hover:text-white cursor-pointer"
              aria-label="Pause"
            >
              <Pause className="w-4 h-4" />
            </button>
          </div>

          <div className="gt-glass-soft rounded-md p-2 w-28 h-28 sm:w-36 sm:h-36">
            <svg viewBox="0 0 100 100" className="w-full h-full overflow-visible">
              {/* Outer track silhouette */}
              <path
                d={mapPath}
                fill="none"
                stroke="rgba(255,255,255,0.22)"
                strokeWidth="5.2"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {/* Inner crisp line */}
              <path
                d={mapPath}
                fill="none"
                stroke="rgba(255,255,255,0.68)"
                strokeWidth="2.1"
                strokeLinejoin="round"
              />
              {/* Start/Finish marker */}
              {startPt && (
                <circle
                  cx={startPt.x * 100}
                  cy={startPt.y * 100}
                  r="2.4"
                  fill="#ffffff"
                  stroke="#e11d48"
                  strokeWidth="1"
                />
              )}
              {/* AI opponent dots */}
              {t.standings
                .filter((d) => !d.isPlayer)
                .map((d) => (
                  <circle
                    key={d.id}
                    cx={d.minimapX * 100}
                    cy={d.minimapY * 100}
                    r="2.7"
                    fill="#f8fafc"
                    stroke="#090b0f"
                    strokeWidth="0.9"
                  />
                ))}
              {/* Player directional marker */}
              {t.standings
                .filter((d) => d.isPlayer)
                .map((d) => (
                  <g
                    key={d.id}
                    transform={`translate(${d.minimapX * 100},${d.minimapY * 100}) rotate(${(-d.heading * 180) / Math.PI})`}
                  >
                    <polygon
                      points="0,-5.5 3.8,4.2 0,2.2 -3.8,4.2"
                      fill="#f43f5e"
                      stroke="#ffffff"
                      strokeWidth="1.1"
                    />
                  </g>
                ))}
            </svg>
          </div>
        </div>
      </div>

      {/* BOTTOM ROW: Tires/G-Force | GT7 Cluster | Radar + Key Hints */}
      <div className="flex flex-col items-end gap-2">
        {/* Proximity Radar docked cleanly above bottom-right so the car's rear stays unobstructed */}
        {t.radar.length > 0 && t.phase === 'racing' && (
          <div className="hidden md:flex gt-glass-soft rounded-full w-24 h-24 relative items-center justify-center border-white/15 mr-1">
            <div className="absolute inset-3 rounded-full border border-white/10" />
            <div className="absolute inset-x-2 top-1/2 h-px bg-white/10" />
            <div className="absolute inset-y-2 left-1/2 w-px bg-white/10" />
            {/* Player car center blip */}
            <div className="w-2.5 h-5 rounded-[2px] bg-white border border-black/50" />
            {t.radar.map((b) => {
              const px = Math.max(-38, Math.min(38, (b.dx / 20) * 40));
              const py = Math.max(-38, Math.min(38, (-b.dz / 20) * 40));
              return (
                <div
                  key={b.id}
                  className={`absolute w-2.5 h-5 rounded-[2px] ${
                    b.danger
                      ? 'bg-rose-500 shadow-[0_0_10px_#f43f5e]'
                      : 'bg-amber-400/90'
                  }`}
                  style={{ transform: `translate(${px}px, ${py}px)` }}
                />
              );
            })}
          </div>
        )}

        <div className="w-full flex items-end justify-between gap-3">
          {/* BOTTOM-LEFT: 4-Tire Temps & G-Force Meter */}
          <div className="hidden md:flex items-center gap-3 gt-glass-soft rounded-md px-3 py-2.5">
            <div className="grid grid-cols-2 gap-x-2.5 gap-y-2">
              <TireCell w={t.wheels[0]} label="FL" />
              <TireCell w={t.wheels[1]} label="FR" />
              <TireCell w={t.wheels[2]} label="RL" />
              <TireCell w={t.wheels[3]} label="RR" />
            </div>
            <div className="w-px h-12 bg-white/12" />
            <div className="relative w-12 h-12 rounded-full border border-white/20 bg-black/35 flex items-center justify-center">
              <div className="absolute inset-2.5 rounded-full border border-white/10" />
              <div className="absolute inset-x-1 top-1/2 h-px bg-white/10" />
              <div className="absolute inset-y-1 left-1/2 w-px bg-white/10" />
              <div
                className="w-2 h-2 rounded-full bg-rose-500 shadow-[0_0_8px_#f43f5e]"
                style={{ transform: `translate(${gDotX}px, ${gDotY}px)` }}
              />
              <span className="absolute -bottom-0.5 text-[8px] font-mono-num text-white/45">
                {Math.hypot(t.gLat, t.gLong).toFixed(1)}G
              </span>
            </div>
            {t.damageEnabled && t.damage.overall > 0.04 && (
              <>
                <div className="w-px h-12 bg-white/12" />
                <div className="flex flex-col items-center gap-0.5" title="Damage Monitor">
                  <svg viewBox="0 0 36 52" className="w-7 h-10">
                    {/* Front bumper/hood */}
                    <path
                      d="M9,8 Q18,2 27,8 L26,18 L10,18 Z"
                      fill={dmgColor(t.damage.front)}
                      stroke="rgba(0,0,0,0.5)"
                      strokeWidth="1"
                    />
                    {/* Left flank */}
                    <rect
                      x="5"
                      y="18"
                      width="6"
                      height="18"
                      rx="2"
                      fill={dmgColor(t.damage.left)}
                    />
                    {/* Right flank */}
                    <rect
                      x="25"
                      y="18"
                      width="6"
                      height="18"
                      rx="2"
                      fill={dmgColor(t.damage.right)}
                    />
                    {/* Engine core */}
                    <rect
                      x="13"
                      y="20"
                      width="10"
                      height="12"
                      rx="2"
                      fill={dmgColor(t.damage.engine)}
                    />
                    {/* Rear / wing */}
                    <path
                      d="M10,36 L26,36 L27,45 Q18,49 9,45 Z"
                      fill={dmgColor(t.damage.rear)}
                      stroke="rgba(0,0,0,0.5)"
                      strokeWidth="1"
                    />
                  </svg>
                  <span
                    className={`text-[8px] font-mono-num font-bold tracking-wider ${
                      t.damage.wingDetached ? 'text-rose-400' : 'text-white/55'
                    }`}
                  >
                    {t.damage.wingDetached
                      ? 'NO WING'
                      : `${Math.round(t.damage.overall * 100)}%`}
                  </span>
                  <div className="flex gap-0.5" title="Tyres FL FR RL RR (red = flat)">
                    {t.damage.tyres.map((v, i) => (
                      <span
                        key={i}
                        className="w-1.5 h-2.5 rounded-[2px]"
                        style={{ backgroundColor: v > 0.25 ? '#ef4444' : 'rgba(255,255,255,0.22)' }}
                      />
                    ))}
                  </div>
                  {t.damage.engine > 0.03 && (
                    <span className="text-[8px] font-mono-num font-bold text-amber-300">
                      PWR -{Math.round(t.damage.engine * 46)}%
                    </span>
                  )}
                </div>
              </>
            )}
          </div>

          {/* BOTTOM-CENTER: Signature GT7 Speed / Gear / RPM / Pedals Cluster */}
          <div className="mx-auto gt-glass rounded-xl px-4 sm:px-5 pt-2.5 pb-2.5 min-w-[270px] sm:min-w-[348px] flex flex-col gap-2">
            {/* Segmented RPM Strip */}
            <div
              className={`flex items-end gap-[2.5px] h-3.5 ${shiftFlash ? 'animate-shift-flash' : ''}`}
            >
              {Array.from({ length: RPM_SEGMENTS }).map((_, i) => {
                const segFrac = (i + 1) / RPM_SEGMENTS;
                const lit = rpmRatio >= segFrac - 0.012;
                let color = 'rgba(255,255,255,0.12)';
                if (lit) {
                  if (segFrac >= redlineRatio) color = '#ef4444';
                  else if (segFrac >= redlineRatio * 0.85) color = '#f59e0b';
                  else color = '#f8fafc';
                } else if (segFrac >= redlineRatio) {
                  color = 'rgba(239,68,68,0.22)';
                }
                const hPct = 58 + (i / (RPM_SEGMENTS - 1)) * 42;
                return (
                  <div
                    key={i}
                    className="flex-1 rounded-[1px] -skew-x-12"
                    style={{ height: `${hPct}%`, backgroundColor: color }}
                  />
                );
              })}
            </div>

            {/* Main Readout Row */}
            <div className="flex items-center justify-between gap-3">
              {/* Left: Brake Bar + ABS + Suggested Gear */}
              <div className="flex items-center gap-2.5 w-24">
                <div className="w-2 h-11 rounded-full bg-white/10 overflow-hidden flex flex-col justify-end">
                  <div
                    className="w-full bg-rose-500 rounded-full transition-[height] duration-75"
                    style={{ height: `${Math.round(t.brake * 100)}%` }}
                  />
                </div>
                <div className="flex flex-col items-start gap-1">
                  <span
                    className={`text-[9px] font-bold tracking-wider px-1.5 py-[1px] rounded ${
                      t.absActive
                        ? 'bg-amber-400 text-black'
                        : 'bg-white/5 text-white/25'
                    }`}
                  >
                    ABS
                  </span>
                  {t.suggestedGear !== null && (
                    <div className="flex items-center gap-1 animate-brake-flash">
                      <span className="font-display text-lg font-bold leading-none px-1.5 py-0.5 rounded bg-rose-600 text-white">
                        {t.suggestedGear}
                      </span>
                      {t.brakeWarning && (
                        <span className="text-[9px] font-bold tracking-wider text-rose-400">
                          BRK
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Center: Gear + Speed */}
              <div className="flex items-center gap-3.5">
                <div
                  className={`font-display text-5xl font-bold leading-none w-10 text-center tabular-nums ${
                    shiftFlash ? 'text-rose-400' : 'text-white'
                  }`}
                >
                  {gearLabel}
                </div>
                <div className="w-px h-10 bg-white/15" />
                <div className="flex flex-col items-end min-w-[78px]">
                  <span className="font-display text-4xl sm:text-[42px] font-bold leading-none text-white tabular-nums tracking-tight">
                    {speedVal}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {t.drsOrDraft && (
                      <span className="text-[9px] font-bold tracking-wider text-sky-300">
                        SLIP
                      </span>
                    )}
                    {t.dirtyAir && (
                      <span className="text-[9px] font-bold tracking-wider text-orange-300">
                        DIRTY AIR
                      </span>
                    )}
                    <span className="text-[10px] font-semibold tracking-[0.18em] text-white/50">
                      {isMph ? 'MPH' : 'KM/H'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Right: TCS + Throttle Bar */}
              <div className="flex items-center justify-end gap-2.5 w-24">
                <div className="flex flex-col items-end gap-1">
                  <span
                    className={`text-[9px] font-bold tracking-wider px-1.5 py-[1px] rounded ${
                      t.tcsActive
                        ? 'bg-amber-400 text-black'
                        : 'bg-white/5 text-white/25'
                    }`}
                  >
                    TCS {settings.tcs}
                  </span>
                  <span className="text-[9px] font-mono-num text-white/40">
                    {Math.round(t.rpm / 100) * 100}
                  </span>
                </div>
                <div className="w-2 h-11 rounded-full bg-white/10 overflow-hidden flex flex-col justify-end">
                  <div
                    className="w-full bg-white rounded-full transition-[height] duration-75"
                    style={{ height: `${Math.round(t.throttle * 100)}%` }}
                  />
                </div>
              </div>
            </div>

            {/* Fuel load — the car gets lighter as it burns, GT-style strategy */}
            <div className="flex items-center gap-2">
              <Fuel
                className={`w-3 h-3 ${
                  t.fuelPct < 0.12 ? 'text-rose-400 animate-pulse' : 'text-white/50'
                }`}
              />
              <div className="flex-1 h-[5px] bg-white/10 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-[width] duration-500 ${
                    t.fuelPct < 0.12 ? 'bg-rose-500' : t.fuelPct < 0.3 ? 'bg-amber-400' : 'bg-white/80'
                  }`}
                  style={{ width: `${Math.max(1.5, t.fuelPct * 100)}%` }}
                />
              </div>
              <span
                className={`font-mono-num text-[9px] w-7 text-right ${
                  t.fuelPct < 0.12 ? 'text-rose-300 font-bold' : 'text-white/50'
                }`}
              >
                {Math.round(t.fuelPct * 100)}%
              </span>
            </div>

            {/* Subtle steering balance micro-bar */}
            <div className="relative h-1 bg-white/10 rounded-full overflow-hidden">
              <div className="absolute left-1/2 top-0 bottom-0 w-px bg-white/25" />
              <div
                className="absolute top-0 bottom-0 w-6 -ml-3 bg-white/80 rounded-full"
                style={{ left: `${50 - t.steer * 46}%` }}
              />
            </div>
          </div>

          {/* BOTTOM-RIGHT: Compact Keycap Hints (gently fade after launch) */}
          <div
            className={`hidden md:flex flex-col items-end gap-1 text-[10px] text-white/65 transition-opacity duration-700 min-w-[144px] ${
              hintsFaded || t.gamepadConnected ? 'opacity-20 hover:opacity-80' : 'opacity-80'
            }`}
          >
            {t.gamepadConnected ? (
              <span className="gt-glass-soft px-2 py-1 rounded tracking-wider">GAMEPAD READY</span>
            ) : (
              <div className="flex flex-wrap justify-end gap-1.5">
                <span className="gt-glass-soft px-1.5 py-0.5 rounded font-mono-num">WASD</span>
                <span className="gt-glass-soft px-1.5 py-0.5 rounded font-mono-num">SPACE</span>
                {settings.transmission === 'manual' && (
                  <span className="gt-glass-soft px-1.5 py-0.5 rounded font-mono-num">Q/E</span>
                )}
                <span className="gt-glass-soft px-1.5 py-0.5 rounded font-mono-num">C</span>
                <span className="gt-glass-soft px-1.5 py-0.5 rounded font-mono-num">B</span>
                <span className="gt-glass-soft px-1.5 py-0.5 rounded font-mono-num">R</span>
              </div>
            )}
          </div>
        </div>

        {/* Touch Controls (visible on small touch screens only) */}
        <div className="flex md:hidden w-full items-center justify-between pt-1 pointer-events-auto">
          <div className="flex items-center gap-2.5">
            <button
              onPointerDown={() => onTouchInput({ steer: 1 })}
              onPointerUp={() => onTouchInput({ steer: 0 })}
              onPointerCancel={() => onTouchInput({ steer: 0 })}
              onPointerLeave={() => onTouchInput({ steer: 0 })}
              className="gt-glass-soft active:bg-white/25 w-16 h-14 rounded-xl flex items-center justify-center font-display text-2xl font-bold"
            >
              ◀
            </button>
            <button
              onPointerDown={() => onTouchInput({ steer: -1 })}
              onPointerUp={() => onTouchInput({ steer: 0 })}
              onPointerCancel={() => onTouchInput({ steer: 0 })}
              onPointerLeave={() => onTouchInput({ steer: 0 })}
              className="gt-glass-soft active:bg-white/25 w-16 h-14 rounded-xl flex items-center justify-center font-display text-2xl font-bold"
            >
              ▶
            </button>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              onPointerDown={() => onTouchInput({ brake: 1 })}
              onPointerUp={() => onTouchInput({ brake: 0 })}
              onPointerCancel={() => onTouchInput({ brake: 0 })}
              onPointerLeave={() => onTouchInput({ brake: 0 })}
              className="gt-glass-soft border-rose-500/40 active:bg-rose-600/50 w-16 h-14 rounded-xl flex items-center justify-center font-display text-xs font-bold tracking-widest text-rose-300"
            >
              BRK
            </button>
            <button
              onPointerDown={() => onTouchInput({ throttle: 1 })}
              onPointerUp={() => onTouchInput({ throttle: 0 })}
              onPointerCancel={() => onTouchInput({ throttle: 0 })}
              onPointerLeave={() => onTouchInput({ throttle: 0 })}
              className="gt-glass-soft border-emerald-400/40 active:bg-emerald-500/45 w-20 h-14 rounded-xl flex items-center justify-center font-display text-xs font-bold tracking-widest text-emerald-300"
            >
              GAS
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
