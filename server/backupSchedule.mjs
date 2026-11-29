import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('./backup.mjs', import.meta.url));
const day = 86_400_000;
const statusName = '.backup-status.json';
const backupName = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tool, ...args], { stdio: ['ignore', 'ignore', 'inherit'], timeout: 20 * 60_000 });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('Backup tool failed')));
  });
}

export async function backupStatus(dataDir, backupDir) {
  if (!backupDir) return { configured: false };
  try { return { configured: true, ...JSON.parse(await readFile(join(dataDir, statusName), 'utf8')) }; }
  catch { return { configured: true }; }
}

export function startBackupSchedule(dataDir, backupDir, frequencyHours = 24) {
  if (!backupDir) return () => {};
  if (!Number.isFinite(frequencyHours) || frequencyHours < 1 || frequencyHours > 168) throw new Error('Set BACKUP_EVERY_HOURS between 1 and 168.');
  if (Buffer.from(process.env.SAFARNAMA_BACKUP_KEY ?? '', 'base64').length !== 32) {
    throw new Error('SAFARNAMA_BACKUP_KEY is required for scheduled backups.');
  }
  const frequency = frequencyHours * 3_600_000;
  const source = resolve(dataDir);
  const target = resolve(backupDir);
  let active = false;
  async function save(status) {
    await writeFile(join(source, statusName), JSON.stringify(status), { mode: 0o600 });
  }
  async function cycle() {
    if (active) return;
    active = true;
    try {
      const previous = await backupStatus(source, target);
      const wait = previous.error ? Math.min(frequency, 3_600_000) : frequency;
      if (Date.now() - Date.parse(previous.checkedAt ?? '') < wait) return;
      const status = { checkedAt: new Date().toISOString(), backupAt: previous.backupAt, restoreAt: previous.restoreAt };
      let step = 'backup';
      try {
        await mkdir(target, { recursive: true });
        await run(['backup', source, target]);
        status.backupAt = new Date().toISOString();
        step = 'restore verification';
        const name = (await readdir(target)).filter(value => backupName.test(value)).sort().at(-1);
        if (!name) throw new Error('No completed backup was found');
        const scratch = await mkdtemp(join(tmpdir(), 'nomadspace-drill-'));
        try {
          await run(['restore', join(target, name), join(scratch, 'restore')]);
          status.restoreAt = new Date().toISOString();
        } finally {
          if (dirname(resolve(scratch)) === resolve(tmpdir()) && basename(scratch).startsWith('nomadspace-drill-')) {
            await rm(scratch, { recursive: true, force: true });
          }
        }
        status.error = undefined;
      } catch {
        status.error = `Scheduled ${step} failed`;
        console.error(status.error);
      }
      await save(status);
    } catch (error) { console.error('Backup status could not be recorded:', error.message); }
    finally { active = false; }
  }
  const initial = setTimeout(() => void cycle(), Math.min(60_000, frequency)).unref();
  const timer = setInterval(() => {
    void backupStatus(source, target).then(status => {
      if (!status.backupAt || Date.now() - Date.parse(status.backupAt) >= day || status.error) void cycle();
      else if (Date.now() - Date.parse(status.checkedAt ?? '') >= frequency) void cycle();
    });
  }, 15 * 60_000).unref();
  return () => { clearTimeout(initial); clearInterval(timer); };
}
