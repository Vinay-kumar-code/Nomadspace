import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, stat, statfs, unlink, writeFile } from 'node:fs/promises';
import { join, resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Busboy from 'busboy';
import { createState, InputError, principal, uuidPattern } from './state.mjs';
import { withoutPhotoMetadata } from './photoPrivacy.mjs';
import { thumbnail } from './thumbs.mjs';
import { backupStatus, startBackupSchedule } from './backupSchedule.mjs';

const MiB = 1024 * 1024;
const mediaTypes = {
  'image/jpeg': [8, b => b[0] === 255 && b[1] === 216 && b[2] === 255],
  'image/png': [8, b => b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))],
  'image/webp': [8, b => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP'],
  'image/gif': [8, b => ['GIF87a','GIF89a'].includes(b.toString('ascii',0,6))],
  'video/mp4': [60, b => b.toString('ascii', 4, 8) === 'ftyp'],
  'video/webm': [60, b => b.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163])) && b.includes('webm')],
};
const fileTypes = {
  '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.mp4': 'video/mp4',
};
const extToMime = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm',
};
const oneDay = 86_400_000;

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

async function bodyOf(request) {
  const limit = 512 * 1024;
  if (+request.headers['content-length'] > limit) throw new InputError('Request too large.', 413);
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new InputError('Request too large.', 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new InputError('Invalid JSON.'); }
}

function rangeOf(header, size) {
  if (!header) return;
  const parts = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!parts || (!parts[1] && !parts[2])) return null;
  const start = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]));
  const end = parts[1] && parts[2] ? Math.min(Number(parts[2]), size - 1) : size - 1;
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start < size && start <= end ? { start, end } : null;
}

async function streamFile(request, response, filename, mime, bytes, cache) {
  const range = rangeOf(request.headers.range, bytes);
  response.setHeader('Accept-Ranges', 'bytes');
  response.setHeader('Cache-Control', cache);
  if (range === null) {
    response.writeHead(416, { 'Content-Range': `bytes */${bytes}` }).end();
    return;
  }
  if (range) response.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${bytes}`);
  response.writeHead(range ? 206 : 200, {
    'Content-Type': mime, 'Content-Length': range ? range.end - range.start + 1 : bytes,
  });
  if (request.method === 'HEAD') response.end();
  else await pipeline(createReadStream(filename, range ?? undefined), response);
}

async function streamBuffer(request, response, buffer, mime, cache) {
  const bytes = buffer.byteLength;
  const range = rangeOf(request.headers.range, bytes);
  response.setHeader('Accept-Ranges', 'bytes');
  response.setHeader('Cache-Control', cache);
  if (range === null) {
    response.writeHead(416, { 'Content-Range': `bytes */${bytes}` }).end();
    return;
  }
  if (range) response.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${bytes}`);
  const slice = range ? buffer.subarray(range.start, range.end + 1) : buffer;
  response.writeHead(range ? 206 : 200, { 'Content-Type': mime, 'Content-Length': slice.byteLength });
  response.end(request.method === 'HEAD' ? undefined : slice);
}

export async function createApp({ dataDir, distDir, verifyToken, origins = [], reserveMiB = 5120,
  warnMiB = Math.max(reserveMiB + 1024, 10240), backupDir, backupHours = 24 }) {
  const dist = resolve(distDir);
  const uploads = join(dataDir, 'uploads');
  await mkdir(uploads, { recursive: true });
  const state = createState(dataDir, dist);

  async function authenticateRequest(request, required) {
    const token = request.headers.authorization;
    if (!token && !required) return undefined;
    if (!token || !/^Bearer [A-Za-z0-9._-]+$/.test(token) || token.length > 8192) throw new InputError('Sign in to continue.', 401);
    let authUser;
    try {
      authUser = verifyToken ? await verifyToken(token) : state.auth.authenticate(token);
    } catch (error) {
      if (error instanceof InputError) throw error;
      throw new InputError('Sign-in verification is temporarily unavailable.', 503);
    }
    if (!authUser) throw new InputError('Your sign-in has expired. Sign in again.', 401);
    if (state.operations.isClosed(authUser.id)) throw new InputError('This Nomadspace account is closed.', 410);
    return authUser;
  }

  async function signedIn(request, required) {
    const authUser = await authenticateRequest(request, required);
    return authUser ? principal(authUser) : undefined;
  }

  let reserved = 0;
  let activeUploads = 0;
  async function validateUpload(temp, mime, bytes) {
    const file = await open(temp, 'r+');
    try {
      const header = Buffer.alloc(Math.min(bytes, 512));
      await file.read(header, 0, header.length, 0);
      if (header.length < 12 || !mediaTypes[mime][1](header)) throw new InputError('This file does not match its media type.', 415);
      if (mime.startsWith('image/')) {
        let cleaned;
        try { cleaned = withoutPhotoMetadata(await readFile(temp), mime); }
        catch { throw new InputError('This photo could not be read.', 415); }
        if (cleaned.length > 8 * MiB) throw new InputError('File exceeds 8 MB.', 413);
        await writeFile(temp, cleaned);
        bytes = cleaned.length;
      }
      await file.sync();
      return bytes;
    } finally { await file.close(); }
  }

  async function upload(request, account) {
    const mime = request.headers['content-type']?.split(';', 1)[0];
    if (!Object.hasOwn(mediaTypes, mime ?? '')) throw new InputError('Use a JPG, PNG, WebP, GIF, MP4, or WebM file.', 415);
    const [limitMiB] = mediaTypes[mime];
    const limit = limitMiB * MiB;
    const supplied = Number(request.headers['content-length']);
    if (Number.isFinite(supplied) && supplied > limit) throw new InputError(`File exceeds ${limitMiB} MB.`, 413);
    if (activeUploads >= 4) throw new InputError('Uploads are busy. Try again in a moment.', 429);
    const reservation = Number.isFinite(supplied) && supplied > 0 ? supplied : limit;
    activeUploads++;
    reserved += reservation;
    const id = randomUUID();
    const temp = join(uploads, id + '.part');
    const final = join(uploads, id);
    try {
      const disk = await statfs(uploads);
      if (disk.bavail * disk.bsize < reserveMiB * MiB + reserved) throw new InputError('The server is low on upload space.', 507);
      let bytes = 0;
      const cap = new Transform({ transform(chunk, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > limit || bytes > reservation) callback(new InputError(`File exceeds ${limitMiB} MB.`, 413));
        else callback(null, chunk);
      } });
      await pipeline(request, cap, createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
      bytes = await validateUpload(temp, mime, bytes);
      await rename(temp, final);
      try { state.addMedia(id, account.profile.id, mime, bytes); }
      catch (error) { await unlink(final).catch(() => {}); throw error; }
      return { url: `/media/uploads/${id}` };
    } finally {
      reserved -= reservation;
      activeUploads--;
      await unlink(temp).catch(() => {});
    }
  }

  async function uploadMultipart(request, account) {
    let parser;
    try { parser = Busboy({ headers: request.headers, limits: { files: 7, fields: 5, fieldSize: 2048, fileSize: 60 * MiB + 1 } }); }
    catch { throw new InputError('This upload form is invalid.'); }
    const maxTotal = 62 * MiB;
    const supplied = Number(request.headers['content-length']);
    if (Number.isFinite(supplied) && supplied > maxTotal) throw new InputError('Upload exceeds 60 MB.', 413);
    if (activeUploads >= 4) throw new InputError('Uploads are busy. Try again in a moment.', 429);
    const reservation = Number.isFinite(supplied) && supplied > 0 ? supplied : maxTotal;
    activeUploads++;
    reserved += reservation;
    const staged = [];
    const jobs = [];
    let committed = false;
    let failure;
    let total = 0;
    const reject = error => { failure ??= error; };
    try {
      const disk = await statfs(uploads);
      if (disk.bavail * disk.bsize < reserveMiB * MiB + reserved) throw new InputError('The server is low on upload space.', 507);
      parser.on('filesLimit', () => reject(new InputError('Choose up to 7 files at once.', 413)));
      parser.on('file', (_field, stream, info) => {
        const mime = info.mimeType === 'application/octet-stream' ? extToMime[extname(info.filename ?? '').toLowerCase()] : info.mimeType;
        const limitMiB = mediaTypes[mime]?.[0];
        if (!limitMiB) {
          reject(new InputError('Use a JPG, PNG, WebP, GIF, MP4, or WebM file.', 415));
          stream.resume();
          return;
        }
        const id = randomUUID();
        const item = { id, mime, bytes: 0, temp: join(uploads, id + '.part'), final: join(uploads, id) };
        staged.push(item);
        const cap = new Transform({ transform(chunk, _encoding, callback) {
          item.bytes += chunk.length;
          if (item.bytes > limitMiB * MiB) reject(new InputError(`File exceeds ${limitMiB} MB.`, 413));
          callback(null, failure ? undefined : chunk);
        } });
        stream.on('limit', () => reject(new InputError(`File exceeds ${limitMiB} MB.`, 413)));
        jobs.push(pipeline(stream, cap, createWriteStream(item.temp, { flags: 'wx', mode: 0o600 })).catch(reject));
      });
      const cap = new Transform({ transform(chunk, _encoding, callback) {
        total += chunk.length;
        if (total > maxTotal || total > reservation) callback(new InputError('Upload exceeds 60 MB.', 413));
        else callback(null, chunk);
      } });
      await new Promise((resolve, fail) => {
        const stop = error => {
          request.unpipe(cap);
          request.resume();
          cap.destroy();
          parser.destroy(error);
        };
        const abort = () => stop(new InputError('Upload was interrupted.'));
        request.once('aborted', abort);
        cap.once('error', stop);
        parser.once('error', error => fail(error instanceof InputError ? error : new InputError('This upload form is invalid.')));
        parser.once('close', () => { request.off('aborted', abort); resolve(); });
        request.pipe(cap).pipe(parser);
      });
      await Promise.all(jobs);
      if (failure) throw failure;
      if (!staged.length) throw new InputError('Choose at least one photo or video to upload.');
      for (const item of staged) item.bytes = await validateUpload(item.temp, item.mime, item.bytes);
      for (const item of staged) await rename(item.temp, item.final);
      state.addMediaBatch(account.profile.id, staged);
      committed = true;
      const files = staged.map(({ id, mime, bytes }) => ({ url: `/media/uploads/${id}`, mime, bytes }));
      return { url: files[0].url, urls: files.map(f => f.url), files };
    } finally {
      await Promise.all(jobs);
      if (!committed) await Promise.all(staged.flatMap(item => [item.temp, item.final]).map(file => unlink(file).catch(() => {})));
      reserved -= reservation;
      activeUploads--;
    }
  }

  async function prune() {
    const cutoff = Date.now() - oneDay;
    const stale = state.pruneMedia(cutoff);
    await Promise.all(stale.map(({ id }) => unlink(join(uploads, id)).catch(() => {})));
    for (const name of await readdir(uploads)) {
      if (!uuidPattern.test(name) && !name.endsWith('.part')) continue;
      const target = join(uploads, name);
      const file = await stat(target).catch(() => null);
      if (file?.isFile() && file.mtimeMs < cutoff && (name.endsWith('.part') || !state.hasMedia(name))) {
        await unlink(target).catch(() => {});
      }
    }
  }
  await prune();
  const stopBackups = startBackupSchedule(dataDir, backupDir, backupHours);
  let warned = false;
  async function checkSpace() {
    try {
      const disk = await statfs(uploads);
      const freeMiB = Math.floor(disk.bavail * disk.bsize / MiB);
      const low = freeMiB <= warnMiB || state.mediaStats().recentBytes / MiB >= freeMiB - reserveMiB;
      if (low && !warned) console.warn(`Nomadspace upload storage warning: ${freeMiB} MiB free. Upload reserve: ${reserveMiB} MiB.`);
      warned = low;
    } catch (error) { console.error('Storage check failed:', error.message); }
  }
  void checkSpace();
  const storageMonitor = setInterval(() => void checkSpace(), 15 * 60_000).unref();
  state.publishDue();
  const publishScheduled = setInterval(() => {
    try { state.publishDue(); } catch (error) { console.error('Scheduled publication failed:', error.message); }
  }, 30_000).unref();
  const sweep = setInterval(() => { void prune().catch(error => console.error('Media cleanup failed:', error.message)); }, 60 * 60 * 1000).unref();

  const app = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    try {
      const method = request.method;
      let pathname, query;
      try {
        const url = new URL(request.url, 'http://localhost');
        pathname = decodeURIComponent(url.pathname);
        query = url.searchParams;
      }
      catch { throw new InputError('Invalid URL.'); }
      const origin = request.headers.origin;
      const api = pathname.startsWith('/api/');
      const mediaPath = pathname.startsWith('/media/');
      if ((api || mediaPath) && origin && origins.includes(origin)) {
        response.setHeader('Access-Control-Allow-Origin', origin);
        response.setHeader('Vary', 'Origin');
        response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Range');
        response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, PUT, POST, DELETE, OPTIONS');
      }
      if (api && origin && !origins.includes(origin)) throw new InputError('Request origin is not allowed.', 403);
      if ((api || mediaPath) && method === 'OPTIONS') { response.writeHead(204).end(); return; }
      if (pathname === '/api/health' && method === 'GET') {
        const disk = await statfs(uploads);
        const ok = Number.isSafeInteger(state.revision()) && disk.bavail * disk.bsize > reserveMiB * MiB;
        json(response, ok ? 200 : 503, { ok });
        return;
      }
      if (pathname === '/api/admin/storage' && method === 'GET') {
        const account = await signedIn(request, true);
        if (account.profile.activeRole !== 'admin') throw new InputError('Only administrators can view storage status.', 403);
        const disk = await statfs(uploads);
        const freeMiB = Math.floor(disk.bavail * disk.bsize / MiB);
        const media = state.mediaStats();
        json(response, 200, { freeMiB, reserveMiB, warnMiB, warning: freeMiB <= warnMiB || media.recentBytes / MiB >= freeMiB - reserveMiB, media,
          backups: await backupStatus(dataDir, backupDir) });
        return;
      }
      if (pathname === '/api/auth/config' && method === 'GET') {
        json(response, 200, { localAuth: true, googleEnabled: false, emailConfirmationRequired: false });
        return;
      }
      if (pathname === '/api/auth/signup' && method === 'POST') {
        json(response, 201, state.auth.signUp(await bodyOf(request)));
        return;
      }
      if (pathname === '/api/auth/signin' && method === 'POST') {
        json(response, 200, state.auth.signIn(await bodyOf(request)));
        return;
      }
      if (pathname === '/api/auth/signout' && method === 'POST') {
        json(response, 200, state.auth.signOut(request.headers.authorization));
        return;
      }
      if (pathname === '/api/auth/me' && method === 'GET') {
        json(response, 200, { user: await authenticateRequest(request, true) });
        return;
      }
      if (pathname === '/api/auth/me' && method === 'PUT') {
        const authUser = await authenticateRequest(request, true);
        json(response, 200, { user: state.auth.updateUser(authUser.id, await bodyOf(request)) });
        return;
      }
      if (pathname === '/api/auth/password' && method === 'POST') {
        const authUser = await authenticateRequest(request, true);
        json(response, 200, state.auth.changePassword(authUser.id, await bodyOf(request), request.headers.authorization));
        return;
      }
      if (pathname === '/api/bootstrap' && method === 'GET') { json(response, 200, state.snapshot(await signedIn(request, false))); return; }
      if (pathname === '/api/me/community' && method === 'GET') {
        json(response, 200, state.operations.states(await signedIn(request, true))); return;
      }
      if (pathname === '/api/me/inquiries' && method === 'GET') {
        json(response, 200, state.operations.inquiries(await signedIn(request, true))); return;
      }
      if (pathname === '/api/me/accountData' && method === 'GET') {
        json(response, 200, state.operations.exportData(await signedIn(request, true))); return;
      }
      if (pathname === '/api/me/closeAccount' && method === 'POST') {
        const account = await signedIn(request, true);
        const result = state.operations.closeAccount(account, await bodyOf(request));
        state.auth.revokeUserSessions(account.profile.id);
        json(response, 200, result);
        return;
      }
      if (pathname === '/api/catalogue' && method === 'GET') {
        json(response, 200, { places: state.catalogue(), revision: state.catalogueRevision() });
        return;
      }
      if (pathname === '/api/dashboard' && method === 'GET') {
        const account = await signedIn(request, false);
        const revision = state.revision();
        json(response, 200, query.get('known') === String(revision) ? { unchanged: true, revision } : state.snapshot(account, true));
        return;
      }
      if (pathname === '/api/feed' && method === 'GET') {
        json(response, 200, state.readPage(await signedIn(request, false), query.get('before')));
        return;
      }
      const story = /^\/api\/stories\/([a-f\d-]{36})(\/comments)?$/i.exec(pathname);
      if (story && method === 'GET') {
        const account = await signedIn(request, false);
        json(response, 200, story[2] ? state.readPage(account, query.get('before'), story[1]) : state.story(story[1], account));
        return;
      }
      const profile = /^\/api\/profiles\/([a-f\d-]{36})$/i.exec(pathname);
      if (profile && method === 'GET') {
        json(response, 200, state.profile(profile[1], await signedIn(request, false)));
        return;
      }

      const sharedJourney = /^\/api\/trips\/shared\/([a-f\d-]{36})$/i.exec(pathname);
      if (sharedJourney && method === 'GET') {
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('X-Robots-Tag', 'noindex, nofollow');
        json(response, 200, state.journeys.readShared(sharedJourney[1]));
        return;
      }
      const journeyShare = /^\/api\/me\/journeyShares\/([a-f\d-]{36})$/i.exec(pathname);
      if (journeyShare && ['GET', 'PUT', 'DELETE'].includes(method)) {
        const account = await signedIn(request, true);
        const [, id] = journeyShare;
        response.setHeader('Cache-Control', 'no-store');
        if (method === 'GET') json(response, 200, state.journeys.shareInfo(account, id));
        else if (method === 'PUT') json(response, 200, state.journeys.share(account, id, await bodyOf(request)));
        else json(response, 200, state.journeys.revokeShare(account, id));
        return;
      }

      const placeCorrections = /^\/api\/destinations\/([a-z\d-]{1,85})\/corrections$/i.exec(pathname);
      if (placeCorrections && method === 'GET') {
        const account = await signedIn(request, true);
        json(response, 200, state.discovery.list(placeCorrections[1], account));
        return;
      }
      const placeCorrection = /^\/api\/public\/corrections\/([a-f\d-]{36})$/i.exec(pathname);
      if (placeCorrection && method === 'PUT') {
        const account = await signedIn(request, true);
        json(response, 200, state.discovery.write(placeCorrection[1], await bodyOf(request), account));
        return;
      }
      const destPhoto = /^\/api\/destinations\/([a-z\d-]{1,80})\/photo$/i.exec(pathname);
      const guideTools = /^\/api\/destinations\/([a-z\d-]{1,85})\/tools$/i.exec(pathname);
      if (guideTools && method === 'GET') {
        json(response, 200, state.guideTools(guideTools[1], await signedIn(request, false)));
        return;
      }
      if (destPhoto && (method === 'GET' || method === 'HEAD')) {
        const photo = state.destinationCoverPhoto(destPhoto[1]);
        if (!photo) throw new InputError('Photo not found.', 404);
        await streamBuffer(request, response, photo.bytes, photo.mime, 'public, max-age=3600');
        return;
      }

      if (pathname === '/api/upload' && method === 'POST') {
        const account = await signedIn(request, true);
        const isMultipart = request.headers['content-type']?.toLowerCase().startsWith('multipart/form-data');
        const result = isMultipart ? await uploadMultipart(request, account) : await upload(request, account);
        json(response, 201, result);
        return;
      }
      if (pathname === '/api/media' && method === 'POST') {
        const account = await signedIn(request, true);
        json(response, 201, await upload(request, account));
        return;
      }
      const deleteMedia = /^\/api\/media\/([a-f\d-]{36})$/i.exec(pathname);
      if (deleteMedia && method === 'DELETE') {
        const account = await signedIn(request, true);
        const id = deleteMedia[1];
        if (state.removeMedia(id, account.profile.id)) await unlink(join(uploads, id)).catch(() => {});
        json(response, 200, { ok: true });
        return;
      }
      const mutation = /^\/api\/(public|me)\/([A-Za-z]+)\/([a-z\d-]{1,80})$/i.exec(pathname);
      if (mutation && (method === 'PUT' || method === 'DELETE')) {
        const account = await signedIn(request, true);
        state.mutate(mutation[1], mutation[2], mutation[3], method === 'PUT' ? await bodyOf(request) : {}, account, method);
        json(response, 200, state.snapshot(account, query.get('compact') === '1'));
        return;
      }
      if (api) throw new InputError('Resource not found.', 404);
      if (method !== 'GET' && method !== 'HEAD') throw new InputError('Method not allowed.', 405);

      if (pathname.startsWith('/media/')) {
        if (pathname === '/media/thumbnail') {
          const source = query.get('path') ?? '';
          const width = Number(query.get('width') ?? '384');
          if (![384, 640].includes(width)) throw new InputError('Unsupported thumbnail size.');
          let input;
          if (/^\/media\/destinations\/(?:gallery\/)?[a-z0-9-]+\.webp$/i.test(source)) {
            input = state.destinationPhoto(source)?.bytes;
          } else if (/^\/media\/uploads\/[a-f0-9-]{36}$/i.test(source)) {
            const id = source.slice('/media/uploads/'.length);
            const file = state.media(id);
            if (file?.mime.startsWith('image/')) input = join(uploads, id);
          }
          if (!input) throw new InputError('Photo not found.', 404);
          let photo;
          try { photo = await thumbnail(source, width, input); }
          catch { throw new InputError('Thumbnail unavailable.', 503); }
          await streamBuffer(request, response, photo, 'image/webp', 'public, max-age=300');
          return;
        }
        if (pathname.startsWith('/media/uploads/')) {
          const id = pathname.slice('/media/uploads/'.length);
          const item = uuidPattern.test(id) ? state.media(id) : null;
          if (!item) throw new InputError('Media not found.', 404);
          await streamFile(request, response, join(uploads, id), item.mime, item.bytes, 'public, max-age=300');
          return;
        }
        const photo = state.destinationPhoto(pathname);
        if (photo) {
          await streamBuffer(request, response, photo.bytes, photo.mime, 'public, max-age=3600');
          return;
        }
        if (pathname.startsWith('/media/destinations/')) throw new InputError('Photo not found.', 404);
      }
      let file = resolve(dist, '.' + pathname);
      if (file !== dist && !file.startsWith(dist + sep)) throw new InputError('Resource not found.', 404);
      if (!extname(pathname)) file = join(dist, 'index.html');
      const info = await stat(file).catch(() => null);
      const mime = fileTypes[extname(file).toLowerCase()];
      if (!info?.isFile() || !mime) throw new InputError('Resource not found.', 404);
      await streamFile(request, response, file, mime, info.size,
        pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    } catch (error) {
      if (response.headersSent || response.destroyed) { response.destroy(); return; }
      if (error instanceof InputError) json(response, error.status, { error: error.message });
      else {
        console.error('Server error:', error.message);
        json(response, 500, { error: 'The server could not complete the request. Try again.' });
      }
    }
  });
  app.requestTimeout = 10 * 60 * 1000;
  app.headersTimeout = 15 * 1000;
  app.on('close', () => { clearInterval(sweep); clearInterval(publishScheduled); clearInterval(storageMonitor); stopBackups(); state.close(); });
  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  const origins = (process.env.SAFARNAMA_ORIGIN ?? '').split(',').map(value => value.trim()).filter(Boolean);
  origins.push('https://appassets.androidplatform.net', `http://localhost:${port}`, `http://127.0.0.1:${port}`);
  if (process.env.NODE_ENV !== 'production') {
    origins.push('http://localhost:5173', 'http://127.0.0.1:5173');
  }
  const reserveMiB = Number(process.env.MIN_FREE_MIB ?? 5120);
  const warnMiB = Math.max(reserveMiB, Number(process.env.WARN_FREE_MIB ?? 10240));
  if (!Number.isFinite(reserveMiB) || reserveMiB < 0) throw new Error('MIN_FREE_MIB must be a nonnegative number.');
  if (!Number.isFinite(warnMiB)) throw new Error('WARN_FREE_MIB must be a number.');
  const app = await createApp({
    dataDir: resolve(process.env.DATA_DIR ?? '.safarnama-data'),
    distDir: resolve(process.env.DIST_DIR ?? 'dist'),
    origins, reserveMiB, warnMiB, backupDir: process.env.SAFARNAMA_BACKUP_DIR || undefined,
    backupHours: Number(process.env.BACKUP_EVERY_HOURS ?? 24),
  });
  app.listen(port, process.env.HOST ?? '0.0.0.0', () => console.log(`Nomadspace listening on port ${port}`));
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => app.close());
}
