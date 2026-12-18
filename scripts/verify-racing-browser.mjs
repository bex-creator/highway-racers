import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Optional integration check: npm install --no-save playwright; npx playwright install chromium-headless-shell
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 640 }, deviceScaleFactor: 1 });
page.setDefaultTimeout(90000);
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 400)); });
await mkdir('.checks', { recursive: true });
const url = `${pathToFileURL(resolve('dist/index.html'))}?debug=1&gfx=low`;
const ready = () => page.waitForFunction(() => {
  const e = window.__apexGT;
  if (!e?.player) return false;
  let loaded = false;
  e.player.visual.root.traverse(o => {
    const materials = o.material ? [].concat(o.material) : [];
    if (materials.some(m => m.customProgramCacheKey() === 'apex-ffd-1')) loaded = true;
  });
  return loaded;
});

try {
  await page.goto(url);
  await ready();
  await page.evaluate(() => {
    const e = window.__apexGT;
    cancelAnimationFrame(e.rafId);
    e.debugSetOrbit(0.88, 0.14, -0.4);
    e.updateShowcase(1);
    e.syncCarVisual(e.player, true);
    e.renderer.render(e.scene, e.camera);
  });
  assert.equal(await page.evaluate(() => window.__apexGT.settings.cameraShake), false);
  await page.screenshot({ path: '.checks/body-before.png', timeout: 90000 });

  const body = await page.evaluate(() => {
    const e = window.__apexGT;
    const before = e.debugInfo();
    e.debugHit(0.7, 2.1, 0.9);
    for (let i = 0; i < 360; i++) e.player.physics.stepSoftBody(1 / 120, true);
    e.syncCarVisual(e.player, true);
    e.renderer.render(e.scene, e.camera);
    return { before, after: e.debugInfo(), chassis: e.player.physics.softBody.diagnostics, damage: e.player.physics.damage };
  });
  assert(body.chassis.yieldedBeams > 0);
  assert(body.chassis.maxDisplacement > 0.06);
  assert.equal(body.chassis.active, false);
  assert.equal(body.before.programs, body.after.programs, 'crashes must not compile new shaders');
  assert.equal(body.before.geometries, body.after.geometries, 'crashes must not clone geometry');
  await page.screenshot({ path: '.checks/body-after.png', timeout: 90000 });
  console.log('Chassis/render check:', JSON.stringify(body));

  await page.getByRole('button', { name: 'SETUP', exact: true }).click();
  const group = page.getByRole('group', { name: 'Camera shake', exact: true });
  assert.equal(await group.getByRole('button', { name: 'OFF', exact: true }).getAttribute('aria-pressed'), 'true');
  await group.getByRole('button', { name: 'SUBTLE', exact: true }).click();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('apexgt_profile_v1')).cameraShake), true);
  await group.getByRole('button', { name: 'OFF', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__apexGT.settings.cameraShake), false);
  await page.screenshot({ path: '.checks/setup-camera.png', timeout: 90000 });
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  // Minimal grid for a fast smoke test; the simulation tests separately cover multi-car impacts.
  await page.evaluate(() => window.__apexGT.settings.opponents = 1);
  await page.getByRole('button', { name: 'START RACE', exact: true }).click();
  await ready();
  const camera = await page.evaluate(() => {
    const e = window.__apexGT;
    const p = e.player.physics;
    const td = e.trackData;
    e.countdownTimer = 4;
    e.setPhase('racing');
    p.placeOnTrack(td, 90, td.def.baseWidth * 0.5 + td.def.shoulderWidth - 1.5, -Math.PI / 2);
    p.vx = p.proj.right.x * 25;
    p.vz = p.proj.right.z * 25;
    const event = p.step(1 / 120,
      { throttle: 0, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false, isAnalogSteer: false },
      td, e.settings, true, true, 3, 1);
    p.vx = p.vz = p.speed = p.vLong = p.yawRate = p.gLong = 0;
    for (let i = 0; i < 360; i++) p.stepSoftBody(1 / 120, true);
    e.camYaw = p.yaw;
    e.camInitialized = false;
    e.camAccelerationOffset = 0;
    e.syncCarVisual(e.player, true);
    e.updateRaceCamera(1 / 60);
    const origin = e.camera.position.clone();
    let maxDrift = 0;
    for (let i = 0; i < 360; i++) {
      e.simTime += 1 / 60;
      e.updateRaceCamera(1 / 60);
      maxDrift = Math.max(maxDrift, origin.distanceTo(e.camera.position));
    }
    e.emitTelemetry();
    e.renderer.render(e.scene, e.camera);
    return { impact: event.impactIntensity, frontDamage: p.damage.front, maxDrift, offset: { ...e.cameraMotion.offset } };
  });
  assert(camera.impact > 0.5, 'a real wall impact should occur');
  assert(camera.frontDamage > 0.4);
  assert(camera.maxDrift < 1e-8, 'damaged parked car camera should be completely steady');
  assert.equal(Math.abs(camera.offset.x) + Math.abs(camera.offset.y), 0);
  console.log('Post-crash camera:', JSON.stringify(camera));

  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  const shake = page.getByRole('switch', { name: 'Camera shake', exact: true });
  assert.equal(await shake.getAttribute('aria-checked'), 'false');
  await shake.click();
  assert.equal(await shake.getAttribute('aria-checked'), 'true');
  await shake.click();
  assert.equal(await shake.getAttribute('aria-checked'), 'false');
  const damage = page.getByRole('switch', { name: 'Soft-body damage', exact: true });
  await damage.click();
  const repaired = await page.evaluate(() => {
    const e = window.__apexGT;
    return { damage: e.player.physics.damage.overall, deformed: e.player.physics.softBody.deformed, active: e.player.physics.softBody.active };
  });
  assert.deepEqual(repaired, { damage: 0, deformed: false, active: false });
  await damage.click();
  await page.screenshot({ path: '.checks/pause-camera.png', timeout: 90000 });

  await shake.click();
  await page.reload();
  await ready();
  assert.equal(await page.evaluate(() => window.__apexGT.settings.cameraShake), true, 'restore saved preference');
  await page.evaluate(() => cancelAnimationFrame(window.__apexGT.rafId));
  assert.equal(errors.length, 0, errors.join('\n'));
  console.log('Setup, Pause, save/reload, damage repair, GPU stability: PASS. No browser errors.');
} finally {
  await browser.close();
}