import React, { useMemo } from 'react';
import {
  Car,
  Check,
  Copy,
  Globe,
  Lock,
  Map as MapIcon,
  Play,
  SlidersHorizontal,
  Sun,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  applyUpgradesToSpec,
  CARS,
  formatLapTime,
  getCarById,
  getTrackById,
  MAX_UPGRADE_LEVEL,
  PAINT_FINISHES,
  TIME_PRESETS,
  TRACKS,
  UPGRADES,
  upgradeCost,
} from '../game/data';
import { buildTrackData } from '../game/trackBuilder';
import type { GameSettings, MenuDrawer, NetUiState, TimeOfDay } from '../game/types';

interface MenuOverlayProps {
  carId: string;
  paintId: string;
  trackId: string;
  timeOfDay: TimeOfDay;
  settings: GameSettings;
  drawer: MenuDrawer;
  trackRecord: (id: string) => number | null;
  balance: number;
  points: number;
  onSelectCar: (id: string) => void;
  onSelectPaint: (id: string) => void;
  onSelectTrack: (id: string) => void;
  onSelectTime: (tod: TimeOfDay) => void;
  onUpdateSettings: (next: GameSettings) => void;
  onSetDrawer: (drawer: MenuDrawer) => void;
  onStartRace: () => void;
  netUi: NetUiState;
  callsign: string;
  onSetCallsign: (name: string) => void;
  onHostRoom: () => void;
  onJoinRoom: (code: string) => void;
  onLeaveRoom: () => void;
  ownedCars: string[];
  upgrades: Record<string, number[]>;
  ownedPaints: string[];
  onBuyCar: (id: string) => void;
  onBuyUpgrade: (carId: string, trackIdx: number) => void;
  onBuyPaint: (id: string) => void;
}

function ApexCrest() {
  return (
    <svg viewBox="0 0 48 48" className="w-10 h-10 shrink-0" fill="none">
      <polygon
        points="24,4 44,38 35,38 24,19 13,38 4,38"
        fill="#f8fafc"
      />
      <polygon points="24,25 32,38 16,38" fill="#e11d48" />
      <rect x="8" y="41" width="32" height="2.4" fill="#e11d48" />
    </svg>
  );
}

function StatBar({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center gap-3 text-[11px]">
      <span className="w-20 text-white/55 tracking-wider uppercase font-medium">
        {label}
      </span>
      <div className="flex-1 h-1.5 bg-white/10 rounded-full overflow-hidden">
        <div
          className="h-full bg-gradient-to-r from-white/75 to-white rounded-full transition-all duration-300"
          style={{ width: `${value}%` }}
        />
      </div>
      <span className="w-7 text-right font-mono-num text-white/85">{value}</span>
    </div>
  );
}

function SegControl<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: Array<{ label: string; value: T }>;
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex bg-black/45 p-0.5 rounded-lg border border-white/10">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={String(opt.value)}
            onClick={() => onChange(opt.value)}
            aria-pressed={active}
            className={`flex-1 px-2.5 py-1.5 text-[11px] font-semibold tracking-wider rounded-md transition cursor-pointer ${
              active
                ? 'bg-white text-black shadow-sm'
                : 'text-white/60 hover:text-white'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function TuneSlider({
  label,
  value,
  min,
  max,
  step,
  lo,
  hi,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  lo: string;
  hi: string;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex justify-between items-baseline text-[11px]">
        <span className="tracking-[0.14em] text-white/70 font-semibold">{label}</span>
        <span className="font-mono-num text-white">{format(value)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-rose-500 cursor-pointer"
      />
      <div className="flex justify-between text-[9px] tracking-wider text-white/40">
        <span>{lo}</span>
        <span>{hi}</span>
      </div>
    </div>
  );
}

export const MenuOverlay: React.FC<MenuOverlayProps> = ({
  carId,
  paintId,
  trackId,
  timeOfDay,
  settings,
  drawer,
  trackRecord,
  balance,
  points,
  onSelectCar,
  onSelectPaint,
  onSelectTrack,
  onSelectTime,
  onUpdateSettings,
  onSetDrawer,
  onStartRace,
  netUi,
  callsign,
  onSetCallsign,
  onHostRoom,
  onJoinRoom,
  onLeaveRoom,
  ownedCars,
  upgrades,
  ownedPaints,
  onBuyCar,
  onBuyUpgrade,
  onBuyPaint,
}) => {
  const car = getCarById(carId);
  const track = getTrackById(trackId);
  const toggleDrawer = (target: MenuDrawer) =>
    onSetDrawer(drawer === target ? 'none' : target);
  const isGuest = netUi.status === 'guest';
  const isHost = netUi.status === 'hosting';
  const online = isGuest || isHost;
  const [joinCode, setJoinCode] = React.useState('');
  const [copied, setCopied] = React.useState(false);
  const copyCode = () => {
    try {
      void navigator.clipboard?.writeText(netUi.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      /* clipboard unavailable */
    }
  };

  // Precompute crisp miniature SVG paths & true lengths once
  const trackPreviews = useMemo(() => {
    return TRACKS.map((def) => {
      const td = buildTrackData(def);
      const path =
        td.minimapPoints
          .map((p, i) => `${i === 0 ? 'M' : 'L'}${(p.x * 100).toFixed(1)},${(p.y * 100).toFixed(1)}`)
          .join(' ') + ' Z';
      return {
        id: def.id,
        lengthKm: (td.totalLength / 1000).toFixed(2),
        elevM: Math.round(td.elevationGain),
        path,
      };
    });
  }, []);

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-5 sm:p-8">
      {/* Subtle top/bottom gradient scrims for crisp legibility without hiding the live 3D car */}
      <div
        className="pointer-events-none fixed inset-x-0 top-0 h-40 -z-10"
        style={{
          background:
            'linear-gradient(180deg, rgba(6,8,12,0.72) 0%, rgba(6,8,12,0) 100%)',
        }}
      />
      <div
        className="pointer-events-none fixed inset-x-0 bottom-0 h-48 -z-10"
        style={{
          background:
            'linear-gradient(0deg, rgba(6,8,12,0.86) 0%, rgba(6,8,12,0) 100%)',
        }}
      />

      {/* TOP BAR: Minimal APEX GT Title Emblem + Active Selection Tag */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <ApexCrest />
          <div className="flex flex-col">
            <div className="flex items-baseline gap-2">
              <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-[0.18em] leading-none text-white gt-text-shadow">
                APEX <span className="text-rose-500">GT</span>
              </h1>
              <span className="hidden sm:inline text-[10px] font-semibold tracking-[0.26em] text-white/55">
                7
              </span>
            </div>
            <span className="text-[10px] font-medium tracking-[0.34em] text-white/60 mt-1">
              THE REAL DRIVING SIMULATOR
            </span>
          </div>
        </div>

        {/* Driver wallet + Time-of-Day quick pills (hidden behind an open drawer on small screens) */}
        <div
          className={`${drawer === 'none' ? 'hidden sm:flex' : 'hidden lg:flex'} items-center gap-2 pointer-events-auto`}
        >
          <div className="gt-glass-soft rounded-full px-3.5 py-2 text-xs font-mono-num font-semibold text-amber-300 tracking-wide">
            Cr. {balance.toLocaleString('en-US')}
          </div>
          <div
            className="gt-glass-soft rounded-full px-3.5 py-2 text-xs font-mono-num font-semibold text-sky-300 tracking-wide"
            title="Championship points earned from race finishes and fastest laps"
          >
            {points} PTS
          </div>
        {drawer === 'none' && (
          <div className="hidden sm:flex items-center gap-1 gt-glass-soft rounded-full px-1.5 py-1">
            <Sun className="w-3.5 h-3.5 text-amber-300/80 ml-2 mr-1" />
            {(Object.keys(TIME_PRESETS) as TimeOfDay[]).map((tod) => (
              <button
                key={tod}
                onClick={() => onSelectTime(tod)}
                className={`px-2.5 py-1 rounded-full text-[10px] font-semibold tracking-[0.14em] transition cursor-pointer ${
                  timeOfDay === tod
                    ? 'bg-white text-black'
                    : 'text-white/60 hover:text-white'
                }`}
              >
                {TIME_PRESETS[tod].label}
              </button>
            ))}
          </div>
        )}
        </div>
      </div>

      {/* RIGHT SLIDE-IN DRAWER (Garage / Circuit / Settings) */}
      {drawer !== 'none' && (
        <div className="pointer-events-auto fixed top-5 right-5 bottom-36 sm:top-6 sm:right-8 sm:bottom-36 lg:bottom-28 w-[calc(100vw-2.5rem)] max-w-[380px] gt-glass rounded-2xl flex flex-col overflow-hidden z-30">
          <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
            <h2 className="font-display text-xl font-bold tracking-[0.18em] text-white">
              {drawer === 'garage'
                ? 'GARAGE'
                : drawer === 'circuit'
                  ? 'WORLD CIRCUITS'
                  : 'ASSIST & RACE'}
            </h2>
            <button
              onClick={() => onSetDrawer('none')}
              className="p-1.5 rounded-lg text-white/60 hover:text-white hover:bg-white/10 transition cursor-pointer"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto gt-scroll p-5 space-y-5">
            {drawer === 'garage' && (
              <>
                <div className="space-y-2">
                  {CARS.map((c) => {
                    const active = c.id === carId;
                    const locked = (c.price ?? 0) > 0 && !ownedCars.includes(c.id);
                    const disp = applyUpgradesToSpec(c, upgrades[c.id] ?? []);
                    const canAfford = balance >= (c.price ?? 0);
                    return (
                      <div
                        key={c.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => !locked && onSelectCar(c.id)}
                        onKeyDown={(e) => {
                          if (!locked && (e.key === 'Enter' || e.key === ' ')) onSelectCar(c.id);
                        }}
                        className={`w-full text-left rounded-xl p-3.5 border transition ${
                          locked
                            ? 'bg-white/[0.02] border-white/10 opacity-85'
                            : active
                              ? 'bg-white/12 border-white/40 cursor-pointer'
                              : 'bg-white/[0.03] border-white/10 hover:bg-white/[0.07] cursor-pointer'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <div className="text-[10px] font-semibold tracking-[0.2em] text-white/50">
                              {c.maker} · {c.category} · {c.drivetrain}
                            </div>
                            <div className="font-display text-lg font-bold tracking-wide text-white mt-0.5 flex items-center gap-2">
                              {c.name}
                              {locked && <Lock className="w-3.5 h-3.5 text-amber-300" />}
                            </div>
                          </div>
                          <div className="text-right">
                            {locked ? (
                              <>
                                <div className="text-[9px] font-semibold tracking-widest text-amber-300">
                                  DEALER PRICE
                                </div>
                                <div className="font-mono-num text-base font-bold leading-none text-amber-200">
                                  Cr. {(c.price ?? 0).toLocaleString('en-US')}
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="text-[9px] font-semibold tracking-widest text-rose-400">
                                  PP
                                </div>
                                <div className="font-mono-num text-lg font-bold leading-none text-white">
                                  {disp.pp}
                                </div>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-3 mt-2 text-[11px] font-mono-num text-white/65">
                          <span>{disp.powerHp} HP</span>
                          <span className="text-white/25">|</span>
                          <span>{disp.weightKg} KG</span>
                          <span className="text-white/25">|</span>
                          <span>{c.topSpeedKmh} KM/H</span>
                        </div>
                        {locked && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              if (canAfford) onBuyCar(c.id);
                            }}
                            disabled={!canAfford}
                            className={`mt-3 w-full py-2 rounded-lg font-display text-sm font-bold tracking-[0.2em] transition ${
                              canAfford
                                ? 'bg-amber-400 hover:bg-amber-300 text-black cursor-pointer'
                                : 'bg-white/5 text-white/35 border border-white/10 cursor-not-allowed'
                            }`}
                          >
                            {canAfford
                              ? 'BUY CAR'
                              : 'NEED Cr. ' + ((c.price ?? 0) - balance).toLocaleString('en-US') + ' MORE'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Paint swatches */}
                <div className="space-y-2.5 pt-1 border-t border-white/10">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="tracking-[0.18em] text-white/55 font-semibold">
                      PAINT FINISH
                    </span>
                    <span className="text-white/80 font-medium">
                      {PAINT_FINISHES.find((p) => p.id === paintId)?.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    {PAINT_FINISHES.map((p) => {
                      const active = p.id === paintId;
                      const paintLocked = (p.price ?? 0) > 0 && !ownedPaints.includes(p.id);
                      const affordPaint = balance >= (p.price ?? 0);
                      return (
                        <button
                          key={p.id}
                          onClick={() => (paintLocked ? affordPaint && onBuyPaint(p.id) : onSelectPaint(p.id))}
                          className={`relative w-9 h-9 rounded-full border-2 flex items-center justify-center transition ${
                            active
                              ? 'border-white scale-110 shadow-[0_0_12px_rgba(255,255,255,0.45)]'
                              : paintLocked
                                ? 'border-white/15 opacity-60 cursor-pointer hover:scale-105'
                                : 'border-white/20 hover:scale-105 cursor-pointer'
                          }`}
                          style={{
                            background: `radial-gradient(circle at 30% 30%, ${p.hex}, #090b0f 150%)`,
                          }}
                          title={
                            paintLocked
                              ? `${p.name} — Cr. ${(p.price ?? 0).toLocaleString('en-US')} (click to buy)`
                              : p.name
                          }
                        >
                          {paintLocked ? (
                            <Lock className="w-3.5 h-3.5 text-white/90 drop-shadow" />
                          ) : (
                            active && <Check className="w-4 h-4 text-white drop-shadow" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Performance bars (reflect purchased upgrades) */}
                <div className="space-y-2 pt-2 border-t border-white/10">
                  <StatBar label="Top Speed" value={applyUpgradesToSpec(car, upgrades[car.id] ?? []).stats.speed} />
                  <StatBar label="Accel" value={applyUpgradesToSpec(car, upgrades[car.id] ?? []).stats.accel} />
                  <StatBar label="Braking" value={applyUpgradesToSpec(car, upgrades[car.id] ?? []).stats.braking} />
                  <StatBar label="Cornering" value={applyUpgradesToSpec(car, upgrades[car.id] ?? []).stats.cornering} />
                </div>

                {/* Performance upgrade shop — credits finally matter */}
                <div className="space-y-2 pt-2 border-t border-white/10">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-[11px] tracking-[0.18em] text-white/55 font-semibold">
                      <TrendingUp className="w-3.5 h-3.5 text-rose-400" />
                      UPGRADES · {car.name.toUpperCase()}
                    </span>
                    <span className="font-mono-num text-[11px] text-amber-200">
                      Cr. {balance.toLocaleString('en-US')}
                    </span>
                  </div>
                  {UPGRADES.map((u, idx) => {
                    const lvl = upgrades[car.id]?.[idx] ?? 0;
                    const cost = upgradeCost(idx, lvl);
                    const maxed = lvl >= MAX_UPGRADE_LEVEL;
                    const afford = balance >= cost;
                    return (
                      <div
                        key={u.id}
                        className="flex items-center justify-between gap-3 rounded-lg bg-white/[0.03] border border-white/10 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-display text-sm font-bold tracking-wide text-white">
                              {u.name}
                            </span>
                            <span className="flex gap-1">
                              {[0, 1, 2].map((s) => (
                                <span
                                  key={s}
                                  className={`w-4 h-1.5 rounded-full ${
                                    s < lvl ? 'bg-rose-500' : 'bg-white/15'
                                  }`}
                                />
                              ))}
                            </span>
                          </div>
                          <div className="text-[10px] text-white/45 truncate">{u.desc}</div>
                        </div>
                        <button
                          onClick={() => !maxed && afford && onBuyUpgrade(car.id, idx)}
                          disabled={maxed || !afford}
                          className={`shrink-0 px-3 py-1.5 rounded-lg font-mono-num text-[11px] font-bold transition ${
                            maxed
                              ? 'bg-white/5 text-white/35 border border-white/10 cursor-default'
                              : afford
                                ? 'bg-amber-400 hover:bg-amber-300 text-black cursor-pointer'
                                : 'bg-white/5 text-white/35 border border-white/10 cursor-not-allowed'
                          }`}
                        >
                          {maxed ? 'MAX' : 'Cr. ' + cost.toLocaleString('en-US')}
                        </button>
                      </div>
                    );
                  })}
                  <p className="text-[10px] leading-relaxed text-white/40">
                    Upgrades are permanent for this car and apply in every race. Win races to earn
                    credits — INSANE pays x2.0.
                  </p>
                </div>
              </>
            )}

            {drawer === 'circuit' && (
              <>
                <div className="space-y-2.5">
                  {TRACKS.map((tr) => {
                    const active = tr.id === trackId;
                    const pv = trackPreviews.find((x) => x.id === tr.id)!;
                    const rec = trackRecord(tr.id);
                    return (
                      <button
                        key={tr.id}
                        onClick={() => onSelectTrack(tr.id)}
                        className={`w-full flex items-center gap-4 text-left rounded-xl p-3.5 border transition cursor-pointer ${
                          active
                            ? 'bg-white/12 border-white/40'
                            : 'bg-white/[0.03] border-white/10 hover:bg-white/[0.07]'
                        }`}
                      >
                        <div className="w-16 h-16 shrink-0 rounded-lg bg-black/45 border border-white/10 p-1.5">
                          <svg viewBox="0 0 100 100" className="w-full h-full">
                            <path
                              d={pv.path}
                              fill="none"
                              stroke={active ? '#f43f5e' : 'rgba(255,255,255,0.65)'}
                              strokeWidth="5"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-[10px] font-semibold tracking-[0.2em] text-white/50">
                            {tr.country}
                          </div>
                          <div className="font-display text-lg font-bold text-white truncate">
                            {tr.name}
                          </div>
                          <div className="flex items-center gap-2.5 mt-1 text-[11px] font-mono-num text-white/65">
                            <span>{pv.lengthKm} KM</span>
                            <span className="text-white/25">·</span>
                            <span>{tr.corners} TURNS</span>
                            <span className="text-white/25">·</span>
                            <span>↑{pv.elevM}M</span>
                          </div>
                          {rec !== null && (
                            <div className="text-[10px] font-mono-num text-emerald-300 mt-1">
                              BEST {formatLapTime(rec)}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Time of day */}
                <div className="space-y-2 pt-2 border-t border-white/10">
                  <div className="text-[11px] tracking-[0.18em] text-white/55 font-semibold">
                    TIME OF DAY
                  </div>
                  <SegControl
                    value={timeOfDay}
                    onChange={onSelectTime}
                    options={(Object.keys(TIME_PRESETS) as TimeOfDay[]).map((k) => ({
                      label: TIME_PRESETS[k].label,
                      value: k,
                    }))}
                  />
                </div>
              </>
            )}

            {drawer === 'settings' && (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <div className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                    GRAPHICS QUALITY
                  </div>
                  <SegControl
                    value={settings.graphics}
                    onChange={(graphics) => onUpdateSettings({ ...settings, graphics })}
                    options={[
                      { label: 'HIGH', value: 'high' },
                      { label: 'MEDIUM', value: 'medium' },
                      { label: 'LOW', value: 'low' },
                    ]}
                  />
                  <p className="text-[10px] leading-relaxed text-white/50">
                    {settings.graphics === 'low'
                      ? 'LOW is on: 62% resolution, 30 fps cap, shadows off, cloud-free sky, shorter draw distance, no smoke particles. Takes effect instantly.'
                      : settings.graphics === 'medium'
                        ? 'MEDIUM: reduced resolution (max 1.25x) and 1024px shadows. Good balance on laptops.'
                        : 'HIGH: full resolution, 2048px sun shadows and sky clouds. Switch to LOW if you feel lag.'}
                  </p>
                </div>

                <div className="space-y-1.5" role="group" aria-label="Camera shake">
                  <div className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                    CAMERA SHAKE
                  </div>
                  <SegControl
                    value={settings.cameraShake ? 'subtle' : 'off'}
                    onChange={(v) => onUpdateSettings({ ...settings, cameraShake: v === 'subtle' })}
                    options={[
                      { label: 'OFF', value: 'off' },
                      { label: 'SUBTLE', value: 'subtle' },
                    ]}
                  />
                  <p className="text-[10px] leading-relaxed text-white/50">
                    {settings.cameraShake
                      ? 'Gentle road feedback and a short impact pulse. No persistent damage vibration.'
                      : 'Stable camera, including after a crash. Car deformation and handling damage stay on.'}
                  </p>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-white/10">
                  <div className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                    MODE
                  </div>
                  <SegControl
                    value={settings.mode}
                    onChange={(mode) => onUpdateSettings({ ...settings, mode })}
                    options={[
                      { label: 'RACE', value: 'race' },
                      { label: 'TIME TRIAL', value: 'timetrial' },
                    ]}
                  />
                </div>

                {settings.mode === 'race' && (
                  <>
                    <div className="space-y-1.5">
                      <div className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                        LAPS
                      </div>
                      <SegControl
                        value={settings.laps}
                        onChange={(laps) => onUpdateSettings({ ...settings, laps })}
                        options={[
                          { label: '1', value: 1 },
                          { label: '3', value: 3 },
                          { label: '5', value: 5 },
                        ]}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                        AI DIFFICULTY
                      </div>
                      <SegControl
                        value={settings.difficulty}
                        onChange={(difficulty) =>
                          onUpdateSettings({ ...settings, difficulty })
                        }
                        options={[
                          { label: 'CLUB', value: 'club' },
                          { label: 'PRO', value: 'pro' },
                          { label: 'MASTER', value: 'master' },
                          { label: 'INSANE', value: 'insane' },
                        ]}
                      />
                      <p
                        className={`text-[10px] leading-relaxed ${
                          settings.difficulty === 'insane'
                            ? 'text-rose-400 font-semibold'
                            : 'text-white/45'
                        }`}
                      >
                        {settings.difficulty === 'insane'
                          ? 'INSANE: zero mercy. Qualifying-pace opening laps, sticky one-move defense you must feint, brutal late braking. Wins pay x2.0 credits +6 bonus PTS. Beatable — but only with perfection and the slipstream.'
                          : settings.difficulty === 'master'
                            ? 'MASTER: near-optimal pace with occasional defensive moves. Pays x1.3.'
                            : settings.difficulty === 'pro'
                              ? 'PRO: competitive racing with light rubber-banding. Standard rewards.'
                              : 'CLUB: relaxed pace, forgiving opponents. Pays x0.7.'}
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex justify-between text-[11px]">
                        <span className="tracking-[0.16em] text-white/55 font-semibold">
                          OPPONENTS
                        </span>
                        <span className="font-mono-num text-white/90">
                          {settings.opponents}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={7}
                        value={settings.opponents}
                        onChange={(e) =>
                          onUpdateSettings({
                            ...settings,
                            opponents: Number(e.target.value),
                          })
                        }
                        className="w-full accent-rose-500 cursor-pointer"
                      />
                    </div>
                  </>
                )}

                <div className="space-y-1.5 pt-2 border-t border-white/10">
                  <div className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                    TRANSMISSION
                  </div>
                  <SegControl
                    value={settings.transmission}
                    onChange={(transmission) =>
                      onUpdateSettings({ ...settings, transmission })
                    }
                    options={[
                      { label: 'AUTO', value: 'auto' },
                      { label: 'MANUAL (Q/E)', value: 'manual' },
                    ]}
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                    TRACTION CONTROL (TCS)
                  </div>
                  <SegControl
                    value={settings.tcs}
                    onChange={(tcs) => onUpdateSettings({ ...settings, tcs })}
                    options={[
                      { label: 'OFF', value: 0 },
                      { label: '1', value: 1 },
                      { label: '2', value: 2 },
                      { label: '3', value: 3 },
                    ]}
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <div className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                      ABS
                    </div>
                    <SegControl
                      value={settings.abs ? 'on' : 'off'}
                      onChange={(v) => onUpdateSettings({ ...settings, abs: v === 'on' })}
                      options={[
                        { label: 'ON', value: 'on' },
                        { label: 'OFF', value: 'off' },
                      ]}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                      UNITS
                    </div>
                    <SegControl
                      value={settings.units}
                      onChange={(units) => onUpdateSettings({ ...settings, units })}
                      options={[
                        { label: 'KM/H', value: 'kmh' },
                        { label: 'MPH', value: 'mph' },
                      ]}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                    SOFT-BODY DAMAGE
                  </div>
                  <SegControl
                    value={settings.damage ? 'on' : 'off'}
                    onChange={(v) => onUpdateSettings({ ...settings, damage: v === 'on' })}
                    options={[
                      { label: 'OFF', value: 'off' },
                      { label: 'ON (SOFT BODY)', value: 'on' },
                    ]}
                  />
                  <p className="text-[10px] leading-relaxed text-white/45">
                    {settings.damage
                      ? 'Physical nodes and beams flex under impact, rebound, and retain crumpled panels. Crush damage affects power, grip and alignment. Turning this off repairs all cars.'
                      : 'Damage disabled. Cars stay pristine with zero performance loss from impacts.'}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                    DRIVING LINE
                  </div>
                  <SegControl
                    value={settings.racingLine}
                    onChange={(racingLine) =>
                      onUpdateSettings({ ...settings, racingLine })
                    }
                    options={[
                      { label: 'OFF', value: 'off' },
                      { label: 'BRAKE', value: 'brake' },
                      { label: 'FULL', value: 'full' },
                    ]}
                  />
                </div>

                {/* GT-style Setup Sheet */}
                <div className="space-y-3 pt-2 border-t border-white/10">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                      TUNING · SETUP SHEET
                    </span>
                    <button
                      onClick={() =>
                        onUpdateSettings({
                          ...settings,
                          tune: { finalDrive: 1, downforce: 1, brakeBiasF: 0.62 },
                        })
                      }
                      className="text-[10px] tracking-wider text-rose-300 hover:text-rose-200 cursor-pointer"
                    >
                      RESET
                    </button>
                  </div>
                  <TuneSlider
                    label="FINAL DRIVE"
                    value={settings.tune.finalDrive}
                    min={0.86}
                    max={1.16}
                    step={0.01}
                    lo="LONG · TOP SPEED"
                    hi="SHORT · ACCEL"
                    format={(v) => v.toFixed(2)}
                    onChange={(finalDrive) =>
                      onUpdateSettings({ ...settings, tune: { ...settings.tune, finalDrive } })
                    }
                  />
                  <TuneSlider
                    label="DOWNFORCE"
                    value={settings.tune.downforce}
                    min={0.6}
                    max={1.4}
                    step={0.01}
                    lo="LOW DRAG"
                    hi="MAX GRIP"
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(downforce) =>
                      onUpdateSettings({ ...settings, tune: { ...settings.tune, downforce } })
                    }
                  />
                  <TuneSlider
                    label="BRAKE BALANCE"
                    value={settings.tune.brakeBiasF}
                    min={0.55}
                    max={0.7}
                    step={0.01}
                    lo="REAR"
                    hi="FRONT"
                    format={(v) => `${Math.round(v * 100)} : ${Math.round((1 - v) * 100)}`}
                    onChange={(brakeBiasF) =>
                      onUpdateSettings({ ...settings, tune: { ...settings.tune, brakeBiasF } })
                    }
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex justify-between text-[11px]">
                    <span className="tracking-[0.16em] text-white/55 font-semibold">
                      AUDIO
                    </span>
                    <span className="font-mono-num text-white/90">
                      {settings.muted ? 'MUTED' : `${Math.round(settings.volume * 100)}%`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={settings.muted ? 0 : Math.round(settings.volume * 100)}
                    onChange={(e) => {
                      const v = Number(e.target.value) / 100;
                      onUpdateSettings({ ...settings, volume: v, muted: v === 0 });
                    }}
                    className="w-full accent-rose-500 cursor-pointer"
                  />
                </div>
              </div>
            )}

            {drawer === 'online' && (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <div className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                    DRIVER CALLSIGN
                  </div>
                  <input
                    value={callsign}
                    maxLength={12}
                    onChange={(e) => onSetCallsign(e.target.value)}
                    disabled={online}
                    className={`w-full bg-black/45 border rounded-lg px-3 py-2 font-display font-bold tracking-[0.2em] text-white outline-none transition ${
                      online
                        ? 'border-white/10 text-white/50 cursor-not-allowed'
                        : 'border-white/15 focus:border-rose-500/60'
                    }`}
                    placeholder="DRIVER"
                  />
                </div>

                {netUi.status === 'off' && (
                  <>
                    <button
                      onClick={onHostRoom}
                      className="w-full py-3 rounded-xl bg-white text-black font-display text-base font-bold tracking-[0.18em] hover:bg-white/90 active:scale-[0.99] transition cursor-pointer"
                    >
                      CREATE ROOM
                    </button>
                    <div className="flex items-center gap-3 text-[10px] tracking-[0.3em] text-white/40">
                      <div className="flex-1 h-px bg-white/10" />
                      OR
                      <div className="flex-1 h-px bg-white/10" />
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={joinCode}
                        onChange={(e) =>
                          setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5))
                        }
                        className="flex-1 bg-black/45 border border-white/15 rounded-lg px-3 py-2.5 font-mono-num text-center text-lg font-bold tracking-[0.4em] text-white outline-none focus:border-rose-500/60 transition"
                        placeholder="CODE"
                      />
                      <button
                        onClick={() => joinCode.length === 5 && onJoinRoom(joinCode)}
                        disabled={joinCode.length !== 5}
                        className={`px-5 rounded-xl font-display text-base font-bold tracking-[0.18em] border transition ${
                          joinCode.length === 5
                            ? 'bg-rose-600 hover:bg-rose-500 text-white border-rose-400/40 cursor-pointer'
                            : 'bg-white/5 text-white/30 border-white/10 cursor-not-allowed'
                        }`}
                      >
                        JOIN
                      </button>
                    </div>
                    <p className="text-[10px] leading-relaxed text-white/45">
                      Rooms run peer-to-peer over WebRTC — no game servers, low latency.
                      The host controls circuit, laps and rules; everyone brings their own car.
                      Up to 6 drivers. Internet required for matchmaking.
                    </p>
                  </>
                )}

                {netUi.status === 'joining' && (
                  <div className="text-center py-4">
                    <div className="font-display text-sm font-bold tracking-[0.24em] text-white/70 animate-pulse">
                      CONTACTING MATCHMAKING SERVER…
                    </div>
                    <button
                      onClick={onLeaveRoom}
                      className="mt-3 text-[11px] tracking-wider text-rose-300 hover:text-rose-200 cursor-pointer"
                    >
                      CANCEL
                    </button>
                  </div>
                )}

                {netUi.error && (
                  <div className="rounded-xl bg-rose-500/15 border border-rose-400/40 px-4 py-3 text-[11px] font-semibold tracking-wider text-rose-200">
                    {netUi.error}
                    <button
                      onClick={onLeaveRoom}
                      className="block mt-2 text-rose-300 underline underline-offset-2 cursor-pointer"
                    >
                      BACK
                    </button>
                  </div>
                )}

                {isHost && (
                  <div className="rounded-xl bg-emerald-500/10 border border-emerald-400/30 p-4 text-center">
                    <div className="text-[10px] font-semibold tracking-[0.26em] text-emerald-300/80">
                      ROOM CODE — SHARE IT
                    </div>
                    <button
                      onClick={copyCode}
                      className="mt-1.5 font-mono-num text-3xl font-bold tracking-[0.45em] text-white hover:text-emerald-200 transition cursor-pointer"
                      title="Copy code"
                    >
                      {netUi.code || '·····'}
                    </button>
                    <div className="mt-1 flex items-center justify-center gap-1.5 text-[10px] text-white/50">
                      <Copy className="w-3 h-3" />
                      {copied ? 'COPIED!' : 'TAP TO COPY'}
                    </div>
                  </div>
                )}

                {isGuest && (
                  <div className="rounded-xl bg-emerald-500/10 border border-emerald-400/30 px-4 py-3 flex items-center gap-2.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
                    <div>
                      <div className="text-[11px] font-bold tracking-[0.16em] text-white">
                        {netUi.hostName}'S LOBBY · {netUi.code}
                      </div>
                      <div className="text-[10px] text-white/55">
                        {netUi.ping > 0 ? `LINK ${netUi.ping} MS` : 'LINK ESTABLISHED'}
                      </div>
                    </div>
                  </div>
                )}

                {(isHost || isGuest) && (
                  <>
                    <div className="space-y-1.5">
                      <div className="text-[11px] tracking-[0.16em] text-white/55 font-semibold">
                        GRID · {netUi.players.length}/6 DRIVERS
                      </div>
                      {netUi.players.map((p, idx) => (
                        <div
                          key={p.connId || 'host'}
                          className={`flex items-center justify-between rounded-lg px-3 py-2 border text-xs ${
                            p.isYou
                              ? 'bg-rose-600/20 border-rose-400/40 text-white'
                              : 'bg-white/[0.03] border-white/10 text-white/75'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{
                                backgroundColor: ['#e5e7eb','#38bdf8','#f97316','#a3e635','#c084fc','#f43f5e'][idx % 6],
                              }}
                            />
                            <span className="font-display font-bold tracking-[0.12em] truncate">
                              {p.name}
                            </span>
                            {p.carId && (
                              <span className="hidden sm:inline text-[10px] text-white/45 truncate">
                                {p.carId}
                              </span>
                            )}
                          </div>
                          <span
                            className={`text-[9px] font-bold tracking-[0.18em] px-1.5 py-[1px] rounded ${
                              p.isHost
                                ? 'bg-amber-400/20 text-amber-300'
                                : p.isYou
                                  ? 'bg-rose-500/25 text-rose-300'
                                  : 'bg-white/5 text-white/40'
                            }`}
                          >
                            {p.isHost ? 'HOST' : p.isYou ? 'YOU' : 'READY'}
                          </span>
                        </div>
                      ))}
                    </div>

                    {isGuest && netUi.inRace && (
                      <div className="rounded-lg bg-amber-500/15 border border-amber-400/35 px-3 py-2 text-[10px] font-semibold tracking-wider text-amber-200">
                        HOST IS RACING — YOU JOIN THE NEXT RACE
                      </div>
                    )}
                    {isGuest && (
                      <p className="text-[10px] leading-relaxed text-white/45">
                        Circuit and rules are controlled by the host. Pick your car and paint in
                        GARAGE — everyone sees your choice instantly.
                      </p>
                    )}

                    <button
                      onClick={onLeaveRoom}
                      className="w-full py-2.5 rounded-xl bg-white/[0.04] hover:bg-rose-600/30 border border-white/10 text-white/70 hover:text-white font-display text-sm font-bold tracking-[0.18em] transition cursor-pointer"
                    >
                      LEAVE ROOM
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* BOTTOM DOCK: Active Car/Circuit Spec + 3 Compact Triggers + Crimson START */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="flex flex-col">
          <div className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.22em] text-white/65 gt-text-shadow">
            <span>{car.maker}</span>
            <span className="text-rose-500">·</span>
            <span>{car.drivetrain}</span>
            <span className="text-rose-500">·</span>
            <span className="font-mono-num">{car.powerHp} HP</span>
            <span className="text-rose-500">·</span>
            <span className="font-mono-num">PP {car.pp}</span>
          </div>
          <div className="font-display text-2xl sm:text-4xl font-bold tracking-wide text-white leading-tight gt-text-shadow">
            {car.name}
          </div>
          <div className="text-xs tracking-[0.18em] text-white/60 gt-text-shadow">
            {track.name.toUpperCase()}
            {settings.mode === 'race'
              ? ` · ${settings.laps} ${settings.laps === 1 ? 'LAP' : 'LAPS'} · ${settings.opponents + 1} CARS`
              : ' · TIME TRIAL'}
          </div>
          <div className="mt-1.5 text-[9px] tracking-wide text-white/35">
            3D model: {car.credit}
          </div>
        </div>

        <div className="pointer-events-auto flex items-center gap-2 sm:gap-2.5 flex-wrap">
          <button
            onClick={() => toggleDrawer('online')}
            className={`relative flex items-center gap-2 px-4 py-3 rounded-xl text-xs font-semibold tracking-[0.16em] transition cursor-pointer ${
              drawer === 'online'
                ? 'bg-white text-black'
                : 'gt-glass hover:bg-white/15 text-white'
            }`}
          >
            <Globe className="w-4 h-4" />
            <span>ONLINE</span>
            {online && (
              <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399] animate-pulse" />
            )}
          </button>

          <button
            onClick={() => toggleDrawer('garage')}
            className={`flex items-center gap-2 px-4 py-3 rounded-xl text-xs font-semibold tracking-[0.16em] transition cursor-pointer ${
              drawer === 'garage'
                ? 'bg-white text-black'
                : 'gt-glass hover:bg-white/15 text-white'
            }`}
          >
            <Car className="w-4 h-4" />
            <span>GARAGE</span>
          </button>

          <button
            onClick={() => !isGuest && toggleDrawer('circuit')}
            title={isGuest ? 'The host controls the circuit' : undefined}
            className={`flex items-center gap-2 px-4 py-3 rounded-xl text-xs font-semibold tracking-[0.16em] transition cursor-pointer ${
              isGuest
                ? 'gt-glass-soft text-white/30 cursor-not-allowed'
                : drawer === 'circuit'
                  ? 'bg-white text-black'
                  : 'gt-glass hover:bg-white/15 text-white'
            }`}
          >
            <MapIcon className="w-4 h-4" />
            <span>CIRCUIT</span>
          </button>

          <button
            onClick={() => !isGuest && toggleDrawer('settings')}
            title={isGuest ? 'The host controls the rules' : undefined}
            className={`flex items-center gap-2 px-4 py-3 rounded-xl text-xs font-semibold tracking-[0.16em] transition cursor-pointer ${
              isGuest
                ? 'gt-glass-soft text-white/30 cursor-not-allowed'
                : drawer === 'settings'
                  ? 'bg-white text-black'
                  : 'gt-glass hover:bg-white/15 text-white'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
            <span className="hidden sm:inline">SETUP</span>
          </button>

          <button
            onClick={() => !isGuest && onStartRace()}
            disabled={isGuest}
            className={`flex items-center gap-2.5 px-7 py-3 rounded-xl font-display text-lg font-bold tracking-[0.18em] border transition ${
              isGuest
                ? 'bg-white/10 border-white/15 text-white/45 cursor-not-allowed'
                : 'bg-rose-600 hover:bg-rose-500 active:scale-[0.98] text-white shadow-[0_10px_30px_rgba(225,29,72,0.48)] border-rose-400/40 cursor-pointer'
            }`}
          >
            <Play className="w-4 h-4 fill-current" />
            <span>
              {isGuest
                ? 'WAITING FOR HOST…'
                : settings.mode === 'race'
                  ? online
                    ? 'START ONLINE RACE'
                    : 'START RACE'
                  : 'DRIVE'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
