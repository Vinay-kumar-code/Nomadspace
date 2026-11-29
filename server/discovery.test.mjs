import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyCatalogueCorrections } from './discoveryFeatures.mjs';
import { createState, principal } from './state.mjs';
import previousValues from '../src/data/catalogueCorrections.json' with { type: 'json' };
import { INDIA_DESTINATIONS } from '../src/data/destinations.ts';

test('corrects proven catalogue defaults and preserves previously edited photo and pin groups', () => {
  const id = 'dest-pirotan-island';
  const seed = INDIA_DESTINATIONS.find(place => place.id === id);
  const original = { id, name: 'Manager name', ...previousValues[id].pin, ...previousValues[id].cover };
  const corrected = applyCatalogueCorrections(original, seed);
  assert.equal(corrected.name, original.name);
  assert.equal(corrected.latitude, 22.6008);
  assert.equal(corrected.longitude, 69.9553);
  assert.equal(corrected.coverImage, '/media/destinations/pirotan-island-v2.webp');
  assert.equal(corrected.photoCredit.author, 'S Ballal');
  assert.equal(corrected.facts.sourceUrl, 'https://jamnagar.nic.in/tourist-place/marine-national-park-pirotan/');
  const edited = { ...original, latitude: 22.60, coverImage: 'https://images.example.test/manager-photo.webp' };
  const preserved = applyCatalogueCorrections(edited, seed);
  assert.equal(preserved.coverImage, edited.coverImage);
  assert.equal(preserved.latitude, edited.latitude);
  assert.equal(preserved.longitude, edited.longitude);
  assert.equal(applyCatalogueCorrections(corrected, seed), corrected);
});

test('validates visitor facts and update dates and protects the correction queue', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'nomadspace-discovery-'));
  const state = createState(dataDir, join(dataDir, 'empty-dist'));
  try {
    const member = principal({ id: randomUUID() });
    const manager = principal({ id: randomUUID() });
    const id = randomUUID();
    const place = {
      name: 'Cypress Lake', state: 'Sikkim', latitude: 27.5, longitude: 88.5,
      overview: 'A lakeside walking route.', category: 'Nature', bestMonths: [8, 9],
      facts: { sourceUrl: 'https://example.test/lake', checkedOn: '2026-01-01', accessibility: 'Step-free trail entrance' },
    };
    assert.throws(() => state.mutate('public', 'places', id, { ...place, bestMonths: [13] }, manager, 'PUT'), /valid months/);
    state.mutate('public', 'places', id, place, manager, 'PUT');
    const saved = state.snapshot(null).places.find(record => record.place.id === id).place;
    assert.equal(saved.facts.accessibility, 'Step-free trail entrance');
    assert.deepEqual(saved.bestMonths, [8, 9]);

    const updateId = randomUUID();
    const update = { destinationId: id, category: 'Travel advisory', title: 'Check lower trail', detail: 'The riverside trail is closed.', startsOn: '2026-10-01', endsOn: '2026-10-05' };
    assert.throws(() => state.mutate('public', 'updates', updateId, { ...update, endsOn: '2026-09-30' }, manager, 'PUT'), /before its start/);
    state.mutate('public', 'updates', updateId, update, manager, 'PUT');
    assert.throws(() => state.mutate('public', 'updates', updateId, update, member, 'PUT'), { status: 403 });
    state.mutate('public', 'updates', updateId, { ...update, endsOn: '2026-10-08' }, manager, 'PUT');
    const updates = state.snapshot(null).updates;
    assert.equal(updates.length, 1);
    assert.equal(updates[0].endsOn, '2026-10-08');
    assert.ok(updates[0].editedAt);

    const correctionId = randomUUID();
    const correction = { destinationId: id, kind: 'Pin', detail: 'The gate is farther north than the marker.' };
    assert.deepEqual(state.discovery.write(correctionId, correction, member), { id: correctionId, status: 'pending' });
    assert.deepEqual(state.discovery.write(correctionId, correction, member), { id: correctionId, status: 'pending' });
    assert.throws(() => state.discovery.write(randomUUID(), correction, member), { status: 409 });
    assert.throws(() => state.discovery.list(id, member), { status: 403 });
    assert.throws(() => state.discovery.write(correctionId, { status: 'dismissed' }, member), { status: 403 });
    assert.equal(state.discovery.list(id, manager).corrections.length, 1);
    state.discovery.write(correctionId, { status: 'accepted' }, manager);
    assert.equal(state.discovery.list(id, manager).corrections.length, 0);
  } finally {
    state.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
