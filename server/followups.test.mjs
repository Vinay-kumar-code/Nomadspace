import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { createApp } from './index.mjs';
import { createState } from './state.mjs';

test('guide, publishing, and account tools enforce permissions and keep private records private', async () => {
  const identities = {
    owner: { id: randomUUID(), user_metadata: { account_type: 'local_guide', username: 'guide_owner' } },
    traveler: { id: randomUUID(), user_metadata: { username: 'review_traveler' } },
    moderator: { id: randomUUID(), app_metadata: { role: 'admin' } },
  };
  const directory = await mkdtemp(join(tmpdir(), 'nomadspace-followups-'));
  const database = join(directory, 'safarnama.sqlite');
  const auth = createServer((request, response) => {
    const user = identities[request.headers.authorization?.slice(7)];
    response.writeHead(user ? 200 : 401, { 'Content-Type': 'application/json' }).end(JSON.stringify(user ?? {}));
  });
  auth.listen(0, '127.0.0.1');
  await once(auth, 'listening');
  const app = await createApp({ dataDir: directory, distDir: resolve('dist'), reserveMiB: 0,
    supabaseUrl: 'http://127.0.0.1:' + auth.address().port, supabaseKey: 'test-key' });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const origin = 'http://127.0.0.1:' + app.address().port;
  const get = (path, user, options = {}) => fetch(origin + path, { ...options,
    headers: { ...(user && { Authorization: 'Bearer ' + user }), ...options.headers } });
  const write = (path, user, body, method = 'PUT') => get(path, user, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const id = randomUUID();
  const post = randomUUID();
  const listing = randomUUID();
  try {
    let result = await get('/media/thumbnail?path=%2Fmedia%2Fdestinations%2Ftaj-mahal.webp');
    assert.equal(result.status, 200, await result.clone().text().catch(() => ''));
    assert.equal(result.headers.get('content-type'), 'image/webp');
    const photo = await sharp(Buffer.from(await result.arrayBuffer())).metadata();
    assert(photo.width <= 384 && photo.height <= 384);
    assert.equal((await get('/api/admin/storage', 'traveler')).status, 403);
    assert.equal((await get('/api/admin/storage', 'moderator')).status, 200);

    const place = { name: 'Example trail', state: 'Goa', region: 'Goa', latitude: 15, longitude: 74,
      overview: 'Original visitor notes.', walkingStops: [{ name: 'Main entrance' }],
      facts: { sourceUrl: 'https://example.test/guide', checkedOn: '2025-01-01', visitMinutes: 45, stepFreeEntrance: 'East gate' } };
    assert.equal((await write('/api/public/places/' + id, 'owner', place)).status, 200);
    assert.equal((await write('/api/me/profile/current?compact=1', 'traveler', {})).status, 200);
    assert.equal((await write('/api/public/guideTools/' + id + '?compact=1', 'owner', { editorId: identities.traveler.id })).status, 200);
    assert.equal((await write('/api/public/places/' + id, 'traveler', { ...place, latitude: 16 })).status, 403);
    assert.equal((await write('/api/public/places/' + id, 'traveler', { ...place, overview: 'Revised visitor notes.' })).status, 200);
    const tools = await get('/api/destinations/' + id + '/tools', 'owner').then(response => response.json());
    assert.equal(tools.history[0].overview, place.overview);
    assert.equal((await write('/api/public/guideTools/' + id, 'owner', { version: tools.history[0].id })).status, 200);

    const scheduleTime = new Date(Date.now() + 3600_000).toISOString();
    assert.equal((await write('/api/public/posts/' + post, 'owner', { format: 'quick_tip', caption: 'A scheduled note', scheduledAt: scheduleTime, replyPolicy: 'closed' })).status, 200);
    assert.equal((await get('/api/stories/' + post)).status, 404);
    assert.equal((await get('/api/dashboard', 'owner').then(response => response.json())).scheduledPosts[0].id, post);
    assert.equal((await get('/api/dashboard').then(response => response.json())).scheduledPosts.length, 0);
    const db = new DatabaseSync(database);
    db.prepare("UPDATE records SET data=json_set(data,'$.scheduledAt','2025-01-01T00:00:00.000Z') WHERE id=?").run(post);
    db.close();
    const state = createState(directory, resolve('dist'));
    state.publishDue();
    state.close();
    assert.equal((await get('/api/stories/' + post)).status, 200);
    assert.equal((await write('/api/public/comments/' + randomUUID(), 'traveler', { postId: post, text: 'A reply' })).status, 403);
    assert.equal((await write('/api/public/reports/' + post, 'traveler', { kind: 'posts', reason: 'Spam' })).status, 200);
    assert.equal((await write('/api/public/moderation/' + post, 'moderator', { kind: 'posts', action: 'hide' })).status, 200);
    const reports = await get('/api/me/community', 'traveler').then(response => response.json());
    assert.equal(reports.reports[0].state, 'Removed');
    assert.equal((await write('/api/public/appeals/' + post, 'owner', { kind: 'posts', reason: 'This is a travel note.' })).status, 200);
    assert.equal((await write('/api/public/appeals/' + post, 'traveler', { kind: 'posts', action: 'restore' })).status, 403);
    assert.equal((await write('/api/public/appeals/' + post, 'moderator', { kind: 'posts', action: 'restore' })).status, 200);

    assert.equal((await write('/api/public/listings/' + listing, 'owner', { destinationId: id, category: 'Tour package',
      title: 'Trail tour', detail: 'An introductory walk', priceInr: 100, tourDetails: { departures: [{ date: '2028-01-01', seats: 0 }] } })).status, 200);
    assert.equal((await write('/api/public/inquiries/' + listing, 'traveler', { message: 'Any more dates?', email: 'test@example.test' })).status, 200);
    const inquiries = await get('/api/me/inquiries', 'owner').then(response => response.json());
    assert.equal(inquiries[0].message, 'Any more dates?');
    assert.deepEqual(await get('/api/me/inquiries', 'traveler').then(response => response.json()), []);
    assert.equal((await write('/api/me/inquiryStatus/' + inquiries[0].id, 'traveler', { resolved: true })).status, 404);
    assert.equal((await get('/api/me/accountData')).status, 401);
    assert.equal((await get('/api/me/accountData', 'owner').then(response => response.json())).profile.id, identities.owner.id);

    assert.equal((await write('/api/me/closeAccount', 'traveler', { confirmation: 'CLOSE', choice: 'remove' }, 'POST')).status, 200);
    assert.equal((await get('/api/me/accountData', 'traveler')).status, 410);
    assert.equal((await get('/api/profiles/' + identities.traveler.id)).status, 404);
  } finally {
    await new Promise(resolve => app.close(resolve));
    await new Promise(resolve => auth.close(resolve));
    if (dirname(resolve(directory)) === resolve(tmpdir())) await rm(directory, { recursive: true, force: true });
  }
});
