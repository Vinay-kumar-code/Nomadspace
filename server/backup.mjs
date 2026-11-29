import { backup, DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, mkdtemp, stat, rename, rm, writeFile, readFile, unlink } from 'node:fs/promises';
import { join, resolve, dirname, relative, isAbsolute } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { tmpdir } from 'node:os';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const magic = Buffer.from('SAFARNAMA-BACKUP-1\n');
const key = Buffer.from(process.env.SAFARNAMA_BACKUP_KEY ?? '', 'base64');
const [mode, source, target] = process.argv.slice(2);
if (!['backup', 'restore'].includes(mode) || !source || !target || key.length !== 32) {
  throw new Error('Use node server/backup.mjs backup DATA_DIR BACKUP_DIR or restore BACKUP_DIR NEW_DATA_DIR. Set SAFARNAMA_BACKUP_KEY to a base64 encoded 32 byte key.');
}
const stagingParent = mode === 'restore' ? dirname(resolve(target)) : tmpdir();
await mkdir(stagingParent, { recursive: true });
const staging = await mkdtemp(join(stagingParent, 'nomadspace-backup-'));
const tagBytes = 16;

async function digest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function encrypt(input, output) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  await writeFile(output, Buffer.concat([magic, nonce]), { flag: 'wx', mode: 0o600 });
  await pipeline(createReadStream(input), cipher, createWriteStream(output, { flags: 'a' }));
  const { appendFile } = await import('node:fs/promises');
  await appendFile(output, cipher.getAuthTag());
}

async function decrypt(input, output) {
  const { open } = await import('node:fs/promises');
  const length = (await stat(input)).size;
  const prefix = Buffer.alloc(magic.length + 12);
  const tag = Buffer.alloc(tagBytes);
  if (length <= prefix.length + tagBytes) throw new Error('Backup file is incomplete.');
  const file = await open(input, 'r');
  try {
    await file.read(prefix, 0, prefix.length, 0);
    await file.read(tag, 0, tag.length, length - tag.length);
  } finally { await file.close(); }
  if (!prefix.subarray(0, magic.length).equals(magic)) throw new Error('Wrong backup file format.');
  const decipher = createDecipheriv('aes-256-gcm', key, prefix.subarray(magic.length));
  decipher.setAuthTag(tag);
  await pipeline(createReadStream(input, { start: prefix.length, end: length - tagBytes - 1 }), decipher,
    createWriteStream(output, { flags: 'wx', mode: 0o600 }));
}

function getFiles(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    if (Object.values(db.prepare('PRAGMA quick_check').get())[0] !== 'ok') throw new Error('SQLite integrity check failed.');
    return db.prepare('SELECT id,bytes FROM media ORDER BY id').all().map(({ id, bytes }) => {
      if (!uuid.test(id) || !Number.isSafeInteger(bytes) || bytes < 1) throw new Error('Invalid upload record in database.');
      return { file: `uploads/${id}`, bytes };
    });
  } finally { db.close(); }
}

async function createBackup() {
  const relativeTarget = relative(resolve(source), resolve(target));
  if (!relativeTarget || (!relativeTarget.startsWith('..') && !isAbsolute(relativeTarget))) {
    throw new Error('Choose a backup folder outside the application data directory.');
  }
  await mkdir(target, { recursive: true });
  const snapshot = join(staging, 'safarnama.sqlite');
  const db = new DatabaseSync(join(source, 'safarnama.sqlite'), { readOnly: true });
  try { await backup(db, snapshot); } finally { db.close(); }
  const files = [{ file: 'safarnama.sqlite', bytes: (await stat(snapshot)).size }, ...getFiles(snapshot)];
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const work = await mkdtemp(join(target, '.incomplete-'));
  try {
    await mkdir(join(work, 'uploads'));
    for (const item of files) {
      const path = item.file === 'safarnama.sqlite' ? snapshot : join(source, item.file);
      if ((await stat(path)).size !== item.bytes) throw new Error(`Upload changed while taking backup: ${item.file}`);
      item.sha256 = await digest(path);
      await encrypt(path, join(work, item.file + '.enc'));
    }
    const manifest = join(staging, 'manifest.json');
    await writeFile(manifest, JSON.stringify({ version: 1, files }), { mode: 0o600 });
    await encrypt(manifest, join(work, 'manifest.json.enc'));
    const final = join(target, stamp);
    await rename(work, final);
    console.log(`Encrypted backup created in ${final}`);
  } finally {
    // Only the unique staging directory made above can be removed.
    await rm(work, { recursive: true, force: true });
  }
}

async function restoreBackup() {
  const destination = resolve(target);
  if (await access(destination).then(() => true, () => false)) throw new Error('Use a new restore directory.');
  await mkdir(join(staging, 'uploads'));
  const manifestPath = join(staging, 'manifest.json');
  await decrypt(join(source, 'manifest.json.enc'), manifestPath);
  const { version, files } = JSON.parse(await readFile(manifestPath));
  if (version !== 1 || !Array.isArray(files) || files[0]?.file !== 'safarnama.sqlite') throw new Error('Invalid backup manifest.');
  const names = new Set();
  for (const item of files) {
    if (names.has(item.file) || (item.file !== 'safarnama.sqlite' && (!item.file.startsWith('uploads/') || !uuid.test(item.file.slice(8))))) {
      throw new Error('Invalid backup path.');
    }
    names.add(item.file);
    const path = join(staging, item.file);
    await decrypt(join(source, item.file + '.enc'), path);
    if ((await stat(path)).size !== item.bytes || await digest(path) !== item.sha256) throw new Error(`Backup validation failed: ${item.file}`);
  }
  for (const item of getFiles(join(staging, 'safarnama.sqlite'))) {
    if (!names.has(item.file) || (await stat(join(staging, item.file))).size !== item.bytes) throw new Error('An upload is missing from the backup.');
  }
  await unlink(manifestPath);
  await rename(staging, destination);
  console.log(`Verified backup restored to ${destination}`);
}

try {
  if (mode === 'backup') await createBackup();
  else await restoreBackup();
} finally { await rm(staging, { recursive: true, force: true }); }
