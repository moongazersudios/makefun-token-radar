// Entrypoint for token-radar-01 (Node 22, standard library only).
// Reads the sealed snapshot, scores pre-token protocols using snapshot-calibrated
// comps and multi-factor launch signals, writes /output/board.json, /output/data.js,
// copies dashboard/ and screenshots/, and generates /output/dossier.json.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateRadar, parseSnapshotText, serializeDataScript, validateBoard } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const REPO_ROOT = fileURLToPath(new URL('.', import.meta.url));
const DOSSIER_TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_LIMITS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_LIMITS = { max_files: 400, max_bytes: 4_194_304 };
const SAFE_FILENAME_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function readCliOption(flag: string, defaultValue: string): string {
  const argv = process.argv.slice(2);
  const prefix = `--${flag}=`;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === `--${flag}` && i + 1 < argv.length) {
      return argv[i + 1]!;
    }
    if (token.startsWith(prefix)) {
      return token.slice(prefix.length);
    }
  }
  return defaultValue;
}

function copyTreeDeterministic(srcDir: string, dstDir: string): string[] {
  if (!existsSync(srcDir)) return [];
  mkdirSync(dstDir, { recursive: true });
  const entries = readdirSync(srcDir, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith('.'))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const copied: string[] = [];
  for (const entry of entries) {
    if (!SAFE_FILENAME_RE.test(entry.name)) {
      throw new Error(`Invalid filename in ${srcDir}: ${entry.name}`);
    }
    const fromPath = join(srcDir, entry.name);
    const toPath = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      const nested = copyTreeDeterministic(fromPath, toPath);
      for (const rel of nested) copied.push(`${entry.name}/${rel}`);
    } else if (entry.isFile()) {
      copyFileSync(fromPath, toPath);
      copied.push(entry.name);
    }
  }
  return copied;
}

function resolveInputPath(rawInput: string): string {
  if (existsSync(rawInput) && statSync(rawInput).isDirectory()) {
    return join(rawInput, 'snapshot.json');
  }
  return rawInput.endsWith('.json') ? rawInput : join(rawInput, 'snapshot.json');
}

function main(): void {
  const inputOption = readCliOption('input', '/input');
  const snapshotPath = resolveInputPath(inputOption);
  if (!existsSync(snapshotPath)) {
    process.stderr.write(`token-radar: snapshot not found at ${snapshotPath}\n`);
    process.exit(2);
  }

  const outputDir = readCliOption('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
  const snapshot = parseSnapshotText(readFileSync(snapshotPath, 'utf8'));
  const { board, payload } = generateRadar(snapshot);

  const boardError = validateBoard(board, snapshot);
  if (boardError !== null) {
    process.stderr.write(`token-radar: board validation failed: ${boardError}\n`);
    process.exit(1);
  }

  mkdirSync(outputDir, { recursive: true });

  const boardDoc = {
    as_of: snapshot.as_of,
    model_version: payload.params.version,
    watchlist_covered: payload.watchlist_covered,
    watchlist_total: payload.watchlist_total,
    rows: board,
  };

  writeFileSync(join(outputDir, 'board.json'), `${JSON.stringify(boardDoc)}\n`, 'utf8');
  writeFileSync(join(outputDir, 'data.js'), serializeDataScript(payload), 'utf8');

  const dashCopied = copyTreeDeterministic(join(REPO_ROOT, 'dashboard'), join(outputDir, 'dashboard'));
  if (!dashCopied.includes('index.html')) {
    process.stderr.write('token-radar: dashboard/index.html is required\n');
    process.exit(1);
  }

  const shotCopied = copyTreeDeterministic(join(REPO_ROOT, 'screenshots'), join(outputDir, 'screenshots'));
  const allowMissingShots = process.argv.includes('--skip-dossier');
  if (!allowMissingShots) {
    if (shotCopied.length < 3) {
      process.stderr.write(
        `token-radar: expected at least 3 screenshots in screenshots/, found ${shotCopied.length}\n`,
      );
      process.exit(1);
    }
    const dossierBytes = buildDossier(outputDir, {
      text_max_bytes: DOSSIER_TEXT_MAX_BYTES,
      screenshots: SCREENSHOT_LIMITS,
      dashboard: DASHBOARD_LIMITS,
    });
    writeFileSync(join(outputDir, 'dossier.json'), dossierBytes);
  }

  process.stdout.write(
    `token-radar: scored ${board.length} pre-token protocols (${payload.watchlist_covered}/${payload.watchlist_total} watchlist, ${payload.early_total} early) and ${payload.live.length} live benchmarks -> ${outputDir}\n`,
  );
}

main();
