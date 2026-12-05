// Launch Radar v3 — entrypoint. Node 22, standard library only, no build step.
//
// Pipeline: read the sealed snapshot, let lib/model.ts fit and price, refuse
// to write anything if the board fails the gate's own shape check, then emit
// board.json, the dashboard data script, a copy of dashboard/ and
// screenshots/, and finally the dossier the scorer rebuilds and compares.
//
//   MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
//
// With no --output, MAKEFUN_OUTPUT_DIR wins, and /output is the last resort
// (that is where the grader mounts its volume).

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const repoDir = fileURLToPath(new URL('.', import.meta.url));

// Caps straight from the rules: the dossier may carry at most this much text,
// this many screenshot bytes, and this much dashboard in total.
const CAPS = {
  text_max_bytes: 65_536,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
};
const SHOT_NAME_OK = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function flagValue(name: string, fallback: string): string {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--' + name && i + 1 < args.length) return args[i + 1];
    if (args[i].startsWith('--' + name + '=')) return args[i].slice(name.length + 3);
  }
  return fallback;
}

function die(message: string, code = 1): never {
  process.stderr.write('launch radar: ' + message + '\n');
  process.exit(code);
}

const inputPath = flagValue('input', '/input');
const snapshotFile = inputPath.endsWith('.json') ? inputPath : join(inputPath, 'snapshot.json');
if (!existsSync(snapshotFile)) {
  die('no snapshot at ' + snapshotFile + ': pass --input <snapshot.json|directory> or mount the sealed /input', 2);
}
const outputDir = flagValue('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(snapshotFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const problem = boardIssue(board, snapshot);
if (problem !== null) die('the model wrote a board the gate refuses: ' + problem);

mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, 'board.json'), JSON.stringify({ rows: board }) + '\n');
writeFileSync(join(outputDir, 'data.js'), dataScript(radar));

function copyFlat(sourceDir: string, targetDir: string): string[] {
  if (!existsSync(sourceDir)) return [];
  mkdirSync(targetDir, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(sourceDir)) {
    if (name.startsWith('.')) continue;
    const full = join(sourceDir, name);
    if (!statSync(full).isFile()) continue;
    copyFileSync(full, join(targetDir, name));
    copied.push(name);
  }
  return copied;
}

const pageFiles = copyFlat(join(repoDir, 'dashboard'), join(outputDir, 'dashboard'));
const shotFiles = copyFlat(join(repoDir, 'screenshots'), join(outputDir, 'screenshots'));
if (shotFiles.length < 3 || shotFiles.length > 4) {
  die('screenshots/ holds ' + shotFiles.length + ' images: hand in 3 or 4, the board, a detail view and a filtered view among them');
}
for (const name of shotFiles) {
  if (!SHOT_NAME_OK.test(name)) die('screenshots/' + name + ': a name is letters, digits and . _ -, 1 to 128 characters');
}

// Dossier last, because it is built from everything written before it.
writeFileSync(join(outputDir, 'dossier.json'), buildDossier(outputDir, CAPS));

const m = radar.meta;
process.stdout.write(
  'launch radar v3: ' + m.scanned + ' protocols scanned, ' + m.no_token + ' record no token, ' +
  m.board_rows + ' ranked (' + m.watchlist_covered + '/' + m.watchlist + ' watchlist), model "' + radar.model.chosen +
  '" on ' + radar.model.n + ' peers, leave-one-out median error x' + radar.model.loo.median_factor.toFixed(2) +
  ', verdicts farm ' + m.farm_count + ' / thin ' + m.thin_count + ' / skip ' + m.skip_count +
  ', total implied $' + m.total_implied_usd.toLocaleString('en-US') + '\n' +
  'launch radar v3: wrote board.json, data.js, dashboard/ (' + pageFiles.length + ' files), screenshots/ (' +
  shotFiles.length + ' images) and dossier.json under ' + outputDir + '\n',
);
