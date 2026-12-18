import { build } from 'esbuild';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const directory = await mkdtemp(join(tmpdir(), 'apex-racing-tests-'));
try {
  const result = await build({
    entryPoints: ['tests/racing-physics.test.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  });
  const entry = join(directory, 'racing.test.cjs');
  await writeFile(entry, result.outputFiles[0].contents);
  const run = spawnSync(process.execPath, ['--test', entry], { stdio: 'inherit' });
  process.exitCode = run.status ?? 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}