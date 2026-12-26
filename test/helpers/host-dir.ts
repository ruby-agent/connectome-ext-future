/**
 * The connectome-host the integration tests run against: HOST_DIR, else the
 * one scripts/link-host.sh recorded in `.host` (gitignored). A host is a
 * checkout (src/index.ts at its root) or an installed release
 * (node_modules/@animalabs/connectome-host).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..', '..');

export function hostDir(): string {
  if (process.env.HOST_DIR) return resolve(process.env.HOST_DIR);
  const recorded = join(root, '.host');
  if (existsSync(recorded)) return readFileSync(recorded, 'utf8').trim();
  throw new Error('no host: run scripts/link-host.sh <connectome-host dir> first, or set HOST_DIR');
}

/** This package's entry point, as a recipe's `extensions.<name>.path`. */
export const EXT = join(root, 'src', 'index.ts');
