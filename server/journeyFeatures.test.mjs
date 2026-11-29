import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { createApp } from './index.mjs';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

test('journeys and collections stay private while shared projection is revocable', async () => {
  const users = { 'Bearer owner': randomUUID(), 'Bearer visitor': randomUUID() };
  const auth = createServer((request, response) => {
    const id = users[request.headers.authorization];
    response.writeHead(id ? 200 : 401, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ id, user_metadata: { account_type: 'traveler' }, app_metadata: {} }));
  });
  const dataDir = await mkdtemp(join(tmpdir(), 'nomadspace-journeys-'));
  let app;
  try {
    app = await createApp({ dataDir, distDir: join(dataDir, 'empty-dist'), supabaseUrl: await listen(auth), supabaseKey: 'test' });
    const origin = await listen(app);
    function request(path, method = 'GET', body, account = 'owner') {
      return fetch(origin + '/api/' + path, {
        method,
        headers: {
          ...(account ? { Authorization: `Bearer ${account}` } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    }
    async function put(path, body, expected = 200) {
      const response = await request(path, 'PUT', body);
      const result = await response.json();
      assert.equal(response.status, expected, result.error);
      return result;
    }

    const destinationId = 'dest-taj-mahal';
    const tripId = randomUUID();
    const named = { destinationId, spotName: 'Taj Mahal', state: 'Uttar Pradesh', latitude: 27.1751, longitude: 78.0421 };
    const at = (stop, dayNumber, orderInDay) => ({ ...stop, id: randomUUID(), dayNumber, orderInDay, stayMinutes: 90 });
    const trip = {
      id: tripId, title: 'Agra weekend', description: 'Private description', shareSlug: randomUUID(), startDate: '2026-12-05',
      dayTitles: { 1: 'Arrive in Agra' }, expenses: [{ id: randomUUID(), label: 'Train ticket', amountInr: 456.75, category: 'Transport' }],
      stops: [
        at({ ...named, notes: 'Private arrival details', costInInr: 120 }, 1, 1),
        at({ spotName: 'Hotel pickup', custom: true, state: '' }, 1, 2),
        at(named, 2, 1),
      ],
    };
    const path = `me/trip/${tripId}`;
    const initial = await put(path, { version: 0, trip });
    assert.equal(initial.account.trips[0].trip.expenses[0].amountInr, 456.75);
    assert.equal(initial.account.trips[0].trip.startDate, trip.startDate);
    assert.equal(initial.account.trips[0].trip.stops[0].destinationId, destinationId);
    assert.equal(initial.account.trips[0].trip.stops[1].latitude, undefined);
    await put(path, { version: 1, trip: { ...trip, stops: [...trip.stops, at(named, 1, 3)] } }, 400);

    const collectionId = randomUUID();
    const collection = { name: 'For later', places: [destinationId], stories: [] };
    await put(`me/collections/${collectionId}`, collection, 409);
    await put(`me/savedPlaces/${destinationId}`, {});
    const saved = await put(`me/collections/${collectionId}`, collection);
    assert.deepEqual(saved.account.collections, [{ id: collectionId, ...collection }]);
    const other = await (await request('bootstrap', 'GET', undefined, 'visitor')).json();
    assert.equal(other.account.trips.length, 0);
    assert.equal(other.account.collections.length, 0);

    const passportPath = `me/passport/${destinationId}`;
    const stamps = await put(passportPath, { visitedOn: '2026-01-02', visitDates: ['2025-06-02', '2026-01-02', '2025-06-02'] });
    assert.deepEqual(stamps.account.passport[0].visitDates, ['2026-01-02', '2025-06-02']);
    const legacy = await put(passportPath, { visitedOn: '2026-01-03' });
    assert.deepEqual(legacy.account.passport[0].visitDates, ['2026-01-03', '2025-06-02']);
    await put(passportPath, { visitedOn: '2999-01-02' }, 400);

    const sharePath = `me/journeyShares/${tripId}`;
    const denied = await request(sharePath, 'PUT', { days: 7 }, 'visitor');
    assert.equal(denied.status, 404);
    const share = await put(sharePath, { days: 7 });
    const getShare = token => request(`trips/shared/${token}`, 'GET', undefined, null);
    const shared = await getShare(share.token);
    assert.equal(shared.status, 200);
    assert.equal(shared.headers.get('cache-control'), 'no-store');
    const publicTrip = await shared.json();
    assert.equal(publicTrip.title, trip.title);
    assert.equal(publicTrip.stops.length, 3);
    assert.equal(publicTrip.stops[0].notes, undefined);
    assert.equal(publicTrip.totalBudgetInr, undefined);
    assert.equal(publicTrip.description, undefined);
    assert.equal(publicTrip.expenses, undefined);
    const revised = await put(sharePath, { days: 1, includeNotes: true, includeBudget: true });
    assert.equal((await getShare(share.token)).status, 404);
    const projection = await (await getShare(revised.token)).json();
    assert.equal(projection.stops[0].notes, 'Private arrival details');
    assert.equal(projection.totalBudgetInr, 120);
    assert.equal((await request(sharePath, 'DELETE')).status, 200);
    assert.equal((await getShare(revised.token)).status, 404);
  } finally {
    if (app?.listening) await new Promise(resolveClose => app.close(resolveClose));
    if (auth.listening) await new Promise(resolveClose => auth.close(resolveClose));
    assert.equal(dirname(resolve(dataDir)), resolve(tmpdir()));
    await rm(dataDir, { recursive: true, force: true });
  }
});
