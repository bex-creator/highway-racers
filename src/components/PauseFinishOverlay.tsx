import React from 'react';
import { Award, Flame, Home, Play, RotateCcw } from 'lucide-react';
import { formatLapTime, racePoints } from '../game/data';
import type { GamePhase, TelemetrySnapshot } from '../game/types';

interface PauseFinishOverlayProps {
  phase: GamePhase;
  t: TelemetrySnapshot;
  damageEnabled: boolean;
  onToggleDamage: () => void;
  cameraShake: boolean;
  onToggleCameraShake: () => void;
  online: boolean;
  isHost: boolean;
  onResume: () => void;
  onRestart: () => void;
  onReturnMenu: () => void;
  onLeaveRoom: () => void;
}

function ordinal(n: number): string {
  if (n === 1) return '1ST';
  if (n === 2) return '2ND';
  if (n === 3) return '3RD';
  return `${n}TH`;
}

export const PauseFinishOverlay: React.FC<PauseFinishOverlayProps> = ({
  phase,
  t,
  damageEnabled,
  onToggleDamage,
  cameraShake,
  onToggleCameraShake,
  online,
  isHost,
  onResume,
  onRestart,
  onReturnMenu,
  onLeaveRoom,
}) => {
  if (phase === 'paused') {
    return (
      <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
        <div className="gt-glass rounded-2xl w-full max-w-sm max-h-[90dvh] overflow-y-auto gt-scroll p-6 flex flex-col gap-5">
          <div className="text-center">
            <div className="text-[10px] font-semibold tracking-[0.28em] text-white/50">
              {t.trackName.toUpperCase()}
            </div>
            <h2 className="font-display text-3xl font-bold tracking-[0.2em] text-white mt-1">
              PAUSED
            </h2>
          </div>

          <div className="flex flex-col gap-2.5">
            {online && (
              <div className="rounded-lg bg-sky-500/10 border border-sky-400/30 px-3 py-2 text-[10px] font-semibold tracking-wider text-sky-200 text-center">
                ONLINE RACES CAN'T BE PAUSED — THE RACE GOES ON
              </div>
            )}
            <button
              onClick={onResume}
              className="flex items-center justify-center gap-2 w-full py-3 rounded-xl bg-white text-black font-display text-base font-bold tracking-[0.18em] hover:bg-white/90 transition cursor-pointer"
            >
              <Play className="w-4 h-4 fill-current" />
              {online ? 'BACK TO RACE' : 'RESUME'}
            </button>
            <button
              onClick={onToggleDamage}
              role="switch"
              aria-label="Soft-body damage"
              aria-checked={damageEnabled}
              className={`flex items-center justify-between w-full px-4 py-2.5 rounded-xl text-xs font-semibold tracking-[0.14em] border transition cursor-pointer ${
                damageEnabled
                  ? 'bg-amber-500/15 border-amber-400/35 text-amber-200 hover:bg-amber-500/25'
                  : 'bg-white/[0.04] border-white/10 text-white/60 hover:text-white hover:bg-white/10'
              }`}
            >
              <span>SOFT-BODY DAMAGE</span>
              <span className="font-mono-num font-bold">
                {damageEnabled ? 'ON' : 'OFF'}
              </span>
            </button>
            <button
              onClick={onToggleCameraShake}
              role="switch"
              aria-label="Camera shake"
              aria-checked={cameraShake}
              className="flex items-center justify-between w-full px-4 py-2.5 rounded-xl text-xs font-semibold tracking-[0.14em] border border-white/15 bg-white/[0.04] text-white/80 hover:bg-white/10 transition cursor-pointer"
            >
              <span>CAMERA SHAKE</span>
              <span className={`font-mono-num font-bold ${cameraShake ? 'text-white' : 'text-emerald-300'}`}>
                {cameraShake ? 'SUBTLE' : 'OFF'}
              </span>
            </button>
            <button
              onClick={onRestart}
              className="flex items-center justify-center gap-2 w-full py-3 rounded-xl bg-white/10 hover:bg-white/18 text-white font-display text-base font-bold tracking-[0.18em] border border-white/12 transition cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              RESTART
            </button>
            <button
              onClick={onReturnMenu}
              className="flex items-center justify-center gap-2 w-full py-3 rounded-xl bg-white/[0.04] hover:bg-rose-600/30 text-white/80 hover:text-white font-display text-base font-bold tracking-[0.18em] border border-white/10 transition cursor-pointer"
            >
              <Home className="w-4 h-4" />
              {online ? 'RETURN TO LOBBY' : 'MAIN MENU'}
            </button>
            {online && !isHost && (
              <button
                onClick={onLeaveRoom}
                className="flex items-center justify-center gap-2 w-full py-3 rounded-xl bg-white/[0.04] hover:bg-rose-600/30 text-white/60 hover:text-white font-display text-base font-bold tracking-[0.18em] border border-white/10 transition cursor-pointer"
              >
                <Home className="w-4 h-4" />
                LEAVE ROOM
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (phase === 'finished') {
    const posColor =
      t.position === 1
        ? 'text-amber-300'
        : t.position === 2
          ? 'text-slate-200'
          : t.position === 3
            ? 'text-amber-600'
            : 'text-white';

    return (
      <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/35 p-4">
        <div className="gt-glass rounded-2xl w-full max-w-lg p-6 sm:p-7 flex flex-col gap-5">
          <div className="flex items-end justify-between border-b border-white/12 pb-4">
            <div>
              <div className="text-[10px] font-semibold tracking-[0.26em] text-rose-400">
                RACE COMPLETE · {t.trackName.toUpperCase()}
              </div>
              <div className="flex items-baseline gap-3 mt-1">
                <span className={`font-display text-6xl font-bold leading-none ${posColor}`}>
                  {ordinal(t.position)}
                </span>
                <span className="font-display text-lg text-white/50">
                  OF {t.totalDrivers}
                </span>
              </div>
            </div>

            {t.cleanRace && (
              <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/20 border border-emerald-400/35 text-emerald-300 text-[10px] font-semibold tracking-[0.16em]">
                <Award className="w-3.5 h-3.5" />
                CLEAN RACE
              </div>
            )}
          </div>

          {/* Key timing metrics */}
          <div className="grid grid-cols-3 gap-2.5 text-center">
            <div className="rounded-xl bg-black/35 border border-white/8 py-2.5 px-2">
              <div className="text-[9px] font-semibold tracking-[0.2em] text-white/45">
                TOTAL TIME
              </div>
              <div className="font-mono-num text-sm sm:text-base font-bold text-white mt-0.5">
                {formatLapTime(t.totalRaceTime)}
              </div>
            </div>
            <div className="rounded-xl bg-black/35 border border-white/8 py-2.5 px-2">
              <div className="text-[9px] font-semibold tracking-[0.2em] text-white/45">
                BEST LAP
              </div>
              <div className="font-mono-num text-sm sm:text-base font-bold text-emerald-300 mt-0.5">
                {formatLapTime(t.bestLapTime)}
              </div>
            </div>
            <div className="rounded-xl bg-black/35 border border-white/8 py-2.5 px-2">
              <div className="text-[9px] font-semibold tracking-[0.2em] text-white/45">
                TRACK RECORD
              </div>
              <div className="font-mono-num text-sm sm:text-base font-bold text-amber-300 mt-0.5">
                {formatLapTime(t.trackRecordTime)}
              </div>
            </div>
          </div>

          {/* Rewards & lap-by-lap history */}
          {t.rewards && (
            <div className="flex items-center justify-between rounded-xl bg-amber-500/10 border border-amber-400/25 px-4 py-2.5">
              <span className="text-[10px] font-semibold tracking-[0.2em] text-white/55">
                REWARDS
              </span>
              <div className="flex items-baseline gap-4 font-mono-num">
                <span className="text-amber-300 font-bold text-base">
                  +{t.rewards.credits.toLocaleString('en-US')} Cr.
                </span>
                <span className="text-sky-300 font-bold text-base">+{t.rewards.xp} EXP</span>
                <span className="text-emerald-300 font-bold text-base">+{t.rewards.points} PTS</span>
              </div>
            </div>
          )}
          {(t.rewards?.fastestLap || (t.rewards?.insaneBonus ?? 0) > 0) && (
            <div className="flex flex-wrap items-center gap-2 -mt-3">
              {t.rewards?.fastestLap && (
                <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-[0.2em] text-fuchsia-300">
                  <Award className="w-3 h-3" />
                  FASTEST LAP · +1 POINT
                </div>
              )}
              {(t.rewards?.insaneBonus ?? 0) > 0 && (
                <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-rose-500/15 border border-rose-400/40 text-[10px] font-bold tracking-[0.18em] text-rose-300">
                  <Flame className="w-3 h-3" />
                  INSANE PODIUM · +{t.rewards?.insaneBonus} PTS
                </div>
              )}
            </div>
          )}
          {t.lapHistory.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {t.lapHistory.map((lt, i) => {
                const isBest = t.bestLapTime !== null && Math.abs(lt - t.bestLapTime) < 1e-6;
                return (
                  <div
                    key={i}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-mono-num border ${
                      isBest
                        ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                        : 'bg-black/30 border-white/10 text-white/70'
                    }`}
                  >
                    <span className="text-white/45 mr-1.5">L{i + 1}</span>
                    {formatLapTime(lt)}
                  </div>
                );
              })}
            </div>
          )}

          {/* Full classification table */}
          <div className="max-h-48 overflow-y-auto gt-scroll rounded-xl bg-black/30 border border-white/8 divide-y divide-white/6">
            {t.standings.map((d) => (
              <div
                key={d.id}
                className={`flex items-center justify-between px-3.5 py-2 text-xs ${
                  d.isPlayer ? 'bg-rose-600/25 font-semibold text-white' : 'text-white/75'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="font-mono-num w-4 text-right text-white/55">
                    {d.position}
                  </span>
                  <span
                    className="w-2 h-3.5 rounded-[1px]"
                    style={{ backgroundColor: d.color }}
                  />
                  <span className="font-display text-sm font-bold tracking-wide truncate">
                    {d.name}
                  </span>
                  <span className="hidden sm:inline text-[10px] text-white/40 truncate">
                    {d.carName}
                  </span>
                </div>
                <div className="flex items-center gap-2.5">
                  {t.totalLaps > 0 && (
                    <span className="font-mono-num text-[10px] text-sky-300/90 w-10 text-right">
                      +{racePoints(d.position)}pt
                    </span>
                  )}
                  <span className="font-mono-num text-[11px] text-white/75">
                    {d.isPlayer
                      ? formatLapTime(d.totalTime)
                      : d.finished
                        ? formatLapTime(d.totalTime)
                        : d.gapSeconds < 0
                          ? `-${Math.abs(d.gapSeconds).toFixed(2)}s`
                          : `+${d.gapSeconds.toFixed(2)}s`}
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center gap-2.5">
            <button
              onClick={onReturnMenu}
              className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-white/10 hover:bg-white/18 text-white font-display text-base font-bold tracking-[0.16em] border border-white/12 transition cursor-pointer"
            >
              <Home className="w-4 h-4" />
              {online ? 'LOBBY' : 'MENU'}
            </button>
            {online ? (
              !isHost && (
                <button
                  onClick={onLeaveRoom}
                  className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-white/[0.04] hover:bg-rose-600/30 text-white/70 hover:text-white font-display text-base font-bold tracking-[0.16em] border border-white/10 transition cursor-pointer"
                >
                  <Home className="w-4 h-4" />
                  LEAVE ROOM
                </button>
              )
            ) : (
              <button
                onClick={onRestart}
                className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-display text-base font-bold tracking-[0.16em] shadow-[0_8px_24px_rgba(225,29,72,0.45)] transition cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                RACE AGAIN
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return null;
};
