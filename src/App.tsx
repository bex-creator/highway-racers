import { useCallback, useEffect, useRef, useState } from 'react';
import { HUD } from './components/HUD';
import { MenuOverlay } from './components/MenuOverlay';
import { PauseFinishOverlay } from './components/PauseFinishOverlay';
import { DEFAULT_SETTINGS, getCarById, getTrackById } from './game/data';
import { RacingEngine } from './game/engine';
import { detectDefaultCameraShake, detectDefaultDamage, detectDefaultGraphics } from './game/quality';
import type {
  GamePhase,
  GameSettings,
  MenuDrawer,
  NetUiState,
  TelemetrySnapshot,
  TimeOfDay,
} from './game/types';

export function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<RacingEngine | null>(null);
  const coinCodeRef = useRef('');

  const [phase, setPhase] = useState<GamePhase>('menu');
  const [drawer, setDrawer] = useState<MenuDrawer>('none');
  const [carId, setCarId] = useState<string>('korsa-v10');
  const [paintId, setPaintId] = useState<string>('rosso-corsa');
  const [trackId, setTrackId] = useState<string>('monte-rosso');
  const [timeOfDay, setTimeOfDay] = useState<TimeOfDay>('golden');
  const [settings, setSettings] = useState<GameSettings>(() => ({
    ...DEFAULT_SETTINGS,
    graphics: detectDefaultGraphics(),
    damage: detectDefaultDamage(),
    cameraShake: detectDefaultCameraShake(),
  }));
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot | null>(null);
  const [balance, setBalance] = useState(0);
  const [points, setPoints] = useState(0);
  const carIdRef = useRef(carId);
  carIdRef.current = carId;
  const [netUi, setNetUi] = useState<NetUiState>({
    status: 'off',
    code: '',
    hostName: '',
    inRace: false,
    players: [],
    ping: 0,
    error: null,
  });
  const [callsign, setCallsign] = useState('DRIVER');
  const [ownedCars, setOwnedCars] = useState<string[]>([]);
  const [ownedPaints, setOwnedPaints] = useState<string[]>([]);
  const [upgrades, setUpgrades] = useState<Record<string, number[]>>({});
  const settingsRef = useRef(settings);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    const engine = new RacingEngine(el, {
      onTelemetry: (snap) => setTelemetry(snap),
      onNetState: (state) => setNetUi(state),
      onPhaseChange: (nextPhase) => {
        setPhase(nextPhase);
        if (nextPhase !== 'menu') setDrawer('none');
        if (nextPhase === 'menu' || nextPhase === 'finished') {
          setBalance(engine.getBalance());
          setPoints(engine.getPoints());
          setOwnedCars(engine.getOwnedCars());
          setOwnedPaints(engine.getOwnedPaints());
          const ups: Record<string, number[]> = {};
          for (const id of engine.getOwnedCars()) ups[id] = engine.getUpgrades(id);
          setUpgrades(ups);
          setCarId(engine.getSelectedCarId());
          setPaintId(engine.getSelectedPaintId());
        }
      },
    });
    engineRef.current = engine;
    setBalance(engine.getBalance());
    setPoints(engine.getPoints());
    setCallsign(engine.getCallsign());
    setOwnedCars(engine.getOwnedCars());
    setOwnedPaints(engine.getOwnedPaints());
    {
      const ups: Record<string, number[]> = {};
      for (const id of engine.getOwnedCars()) ups[id] = engine.getUpgrades(id);
      setUpgrades(ups);
    }
    // Apply the auto-detected / remembered quality preset right away
    engine.updateSettings(settingsRef.current);

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [settingsRef]);

  // Sync mute icon when pressing M hotkey
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTextEntry =
        target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? '');
      if (isTextEntry) {
        coinCodeRef.current = '';
        return;
      }

      if (!e.repeat && /^\d$/.test(e.key)) {
        coinCodeRef.current = (coinCodeRef.current + e.key).slice(-4);
        if (coinCodeRef.current === '1234') {
          if (engineRef.current?.redeemCoinCode('1234')) {
            setBalance(engineRef.current.getBalance());
          }
          coinCodeRef.current = '';
        }
      } else if (e.key !== 'Shift' && e.key !== 'Control' && e.key !== 'Alt' && e.key !== 'Meta') {
        coinCodeRef.current = '';
      }

      if (e.code === 'KeyM' && !e.repeat) {
        const next = { ...settingsRef.current, muted: !settingsRef.current.muted };
        settingsRef.current = next;
        setSettings(next);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleSetDrawer = useCallback((next: MenuDrawer) => {
    setDrawer(next);
    engineRef.current?.setActiveDrawer(next);
  }, []);

  const handleSelectCar = useCallback((id: string) => {
    const defPaint = getCarById(id).defaultPaintId;
    setCarId(id);
    setPaintId(defPaint);
    engineRef.current?.selectCar(id, defPaint);
    engineRef.current?.netGuestSelectCar(id, defPaint);
  }, []);

  const handleSelectPaint = useCallback((id: string) => {
    setPaintId(id);
    engineRef.current?.selectPaint(id);
    engineRef.current?.netGuestSelectCar(carIdRef.current, id);
  }, []);

  const handleSelectTrack = useCallback((id: string) => {
    const defTime = getTrackById(id).defaultTime;
    setTrackId(id);
    setTimeOfDay(defTime);
    engineRef.current?.selectTrack(id);
  }, []);

  const handleSelectTime = useCallback((tod: TimeOfDay) => {
    setTimeOfDay(tod);
    engineRef.current?.setTimeOfDay(tod);
  }, []);

  const handleUpdateSettings = useCallback((next: GameSettings) => {
    settingsRef.current = next;
    setSettings(next);
    engineRef.current?.updateSettings(next);
  }, []);

  const handleToggleMute = useCallback(() => {
    const prev = settingsRef.current;
    handleUpdateSettings({ ...prev, muted: !prev.muted });
  }, [handleUpdateSettings]);

  const handleStartRace = useCallback(() => {
    setDrawer('none');
    engineRef.current?.startRace();
  }, []);

  const handleToggleLowGraphics = useCallback(() => {
    const prev = settingsRef.current;
    handleUpdateSettings({ ...prev, graphics: prev.graphics === 'low' ? 'high' : 'low' });
  }, [handleUpdateSettings]);

  const handleToggleDamage = useCallback(() => {
    const prev = settingsRef.current;
    handleUpdateSettings({ ...prev, damage: !prev.damage });
  }, [handleUpdateSettings]);

  const handleToggleCameraShake = useCallback(() => {
    const prev = settingsRef.current;
    handleUpdateSettings({ ...prev, cameraShake: !prev.cameraShake });
  }, [handleUpdateSettings]);

  const handlePause = useCallback(() => {
    engineRef.current?.pauseRace();
  }, []);

  const handleResume = useCallback(() => {
    engineRef.current?.resumeRace();
  }, []);

  const handleReturnMenu = useCallback(() => {
    setDrawer('none');
    engineRef.current?.setActiveDrawer('none');
    engineRef.current?.returnToMenu();
  }, []);

  const handleCycleCamera = useCallback(() => {
    engineRef.current?.cycleCamera();
  }, []);

  const handleTouchInput = useCallback(
    (partial: { throttle?: number; brake?: number; steer?: number }) => {
      engineRef.current?.setTouchInput(partial);
    },
    []
  );

  const handleSetCallsign = useCallback((name: string) => {
    setCallsign(name);
    engineRef.current?.setCallsign(name);
  }, []);

  const handleHostRoom = useCallback(() => {
    engineRef.current?.hostRoom();
  }, []);

  const handleJoinRoom = useCallback((code: string) => {
    engineRef.current?.joinRoom(code);
  }, []);

  const handleLeaveRoom = useCallback(() => {
    engineRef.current?.leaveRoomAndMenu();
  }, []);

  const refreshEconomy = useCallback(() => {
    const e = engineRef.current;
    if (!e) return;
    setCarId(e.getSelectedCarId());
    setPaintId(e.getSelectedPaintId());
    setBalance(e.getBalance());
    setOwnedCars(e.getOwnedCars());
    setOwnedPaints(e.getOwnedPaints());
    const ups: Record<string, number[]> = {};
    for (const id of e.getOwnedCars()) ups[id] = e.getUpgrades(id);
    setUpgrades(ups);
  }, []);

  const handleBuyCar = useCallback(
    (id: string) => {
      if (engineRef.current?.buyCar(id)) refreshEconomy();
    },
    [refreshEconomy]
  );

  const handleBuyUpgrade = useCallback(
    (carId: string, trackIdx: number) => {
      if (engineRef.current?.buyUpgrade(carId, trackIdx)) refreshEconomy();
    },
    [refreshEconomy]
  );

  const handleBuyPaint = useCallback(
    (id: string) => {
      if (engineRef.current?.buyPaint(id)) refreshEconomy();
    },
    [refreshEconomy]
  );

  const getTrackRecord = useCallback((id: string) => {
    return engineRef.current?.getTrackRecord(id) ?? null;
  }, []);

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#090b0f]">
      {/* Full-viewport live 3D WebGL canvas */}
      <div
        ref={mountRef}
        className={`absolute inset-0 w-full h-full ${
          phase === 'menu' ? 'cursor-grab active:cursor-grabbing' : 'cursor-none'
        }`}
      />

      {/* Frameless live-canvas Scapes Menu */}
      {phase === 'menu' && (
        <MenuOverlay
          carId={carId}
          paintId={paintId}
          trackId={trackId}
          timeOfDay={timeOfDay}
          settings={settings}
          drawer={drawer}
          trackRecord={getTrackRecord}
          balance={balance}
          points={points}
          onSelectCar={handleSelectCar}
          onSelectPaint={handleSelectPaint}
          onSelectTrack={handleSelectTrack}
          onSelectTime={handleSelectTime}
          onUpdateSettings={handleUpdateSettings}
          onSetDrawer={handleSetDrawer}
          onStartRace={handleStartRace}
          netUi={netUi}
          callsign={callsign}
          onSetCallsign={handleSetCallsign}
          onHostRoom={handleHostRoom}
          onJoinRoom={handleJoinRoom}
          onLeaveRoom={handleLeaveRoom}
          ownedCars={ownedCars}
          upgrades={upgrades}
          ownedPaints={ownedPaints}
          onBuyCar={handleBuyCar}
          onBuyUpgrade={handleBuyUpgrade}
          onBuyPaint={handleBuyPaint}
        />
      )}

      {/* Racing HUD */}
      {(phase === 'countdown' || phase === 'racing' || phase === 'paused') && telemetry && (
        <HUD
          t={telemetry}
          settings={settings}
          onPause={handlePause}
          onCycleCamera={handleCycleCamera}
          onToggleMute={handleToggleMute}
          lowGraphics={settings.graphics === 'low'}
          onToggleLowGraphics={handleToggleLowGraphics}
          onTouchInput={handleTouchInput}
        />
      )}

      {/* Pause & Post-Race Podium Overlays */}
      {(phase === 'paused' || phase === 'finished') && telemetry && (
        <PauseFinishOverlay
          phase={phase}
          t={telemetry}
          damageEnabled={settings.damage}
          onToggleDamage={handleToggleDamage}
          cameraShake={settings.cameraShake}
          onToggleCameraShake={handleToggleCameraShake}
          online={netUi.status === 'hosting' || netUi.status === 'guest'}
          isHost={netUi.status === 'hosting'}
          onResume={handleResume}
          onRestart={handleStartRace}
          onReturnMenu={netUi.status === 'hosting' || netUi.status === 'guest' ? () => { engineRef.current?.returnToMenu(); } : handleReturnMenu}
          onLeaveRoom={handleLeaveRoom}
        />
      )}
    </div>
  );
}

export default App;
