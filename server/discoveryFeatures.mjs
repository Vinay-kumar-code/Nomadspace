import corrections from '../src/data/catalogueCorrections.json' with { type: 'json' };

const kinds = new Set(['Pin', 'Photo', 'Guide details', 'Duplicate']);
const dispositions = new Set(['accepted', 'dismissed']);
const correctionId = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;

// The compared fields form groups: coordinates, photo/credit, and sourced facts.
// If someone edited part of a group in the live guide, leave the entire group alone.
export function applyCatalogueCorrections(previous, seed) {
  let updated = previous;
  for (const previousValues of Object.values(corrections[seed.id] ?? {})) {
    const fields = Object.keys(previousValues);
    if (fields.every(key => JSON.stringify(previous[key] ?? null) === JSON.stringify(previousValues[key]))) {
      if (fields.some(key => JSON.stringify(previous[key]) !== JSON.stringify(seed[key]))) {
        updated = { ...updated };
        for (const key of fields) updated[key] = seed[key];
      }
    }
  }
  return updated;
}

export function createDiscovery(db, { destination, canManage, InputError }) {
  db.exec(`CREATE TABLE IF NOT EXISTS destination_corrections (
    id TEXT PRIMARY KEY, destinationId TEXT NOT NULL, reporterId TEXT NOT NULL,
    kind TEXT NOT NULL, detail TEXT NOT NULL, sourceUrl TEXT,
    status TEXT NOT NULL DEFAULT 'pending', createdAt TEXT NOT NULL,
    reviewedBy TEXT, reviewedAt TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS destination_corrections_one_pending
    ON destination_corrections (reporterId, destinationId, kind) WHERE status='pending';
  CREATE INDEX IF NOT EXISTS destination_corrections_place_status
    ON destination_corrections (destinationId, status, createdAt DESC);`);
  const find = db.prepare('SELECT * FROM destination_corrections WHERE id=?');
  const pending = db.prepare(`SELECT id FROM destination_corrections
    WHERE reporterId=? AND destinationId=? AND kind=? AND status='pending'`);
  const insert = db.prepare(`INSERT INTO destination_corrections
    (id, destinationId, reporterId, kind, detail, sourceUrl, createdAt) VALUES (?,?,?,?,?,?,?)`);
  const list = db.prepare(`SELECT id, kind, detail, sourceUrl, createdAt FROM destination_corrections
    WHERE destinationId=? AND status='pending' ORDER BY createdAt DESC, id LIMIT 100`);
  const resolve = db.prepare(`UPDATE destination_corrections SET status=?, reviewedBy=?, reviewedAt=?
    WHERE id=? AND status='pending'`);

  return {
    list(destinationId, account) {
      destination(destinationId);
      if (!canManage(destinationId, account)) throw new InputError('Only this destination’s manager can review suggestions.', 403);
      return { corrections: list.all(destinationId) };
    },
    write(id, body, account) {
      if (!correctionId.test(id)) throw new InputError('Invalid correction ID.');
      const prior = find.get(id);
      const owner = account.profile.id;
      if (body?.status !== undefined) {
        if (!prior) throw new InputError('Correction not found.', 404);
        if (!canManage(prior.destinationId, account)) throw new InputError('Only this destination’s manager can review suggestions.', 403);
        if (!dispositions.has(body.status)) throw new InputError('Invalid review decision.');
        if (prior.status !== 'pending' && prior.status !== body.status) throw new InputError('This suggestion was already reviewed.', 409);
        resolve.run(body.status, owner, new Date().toISOString(), id);
        return { id, status: body.status };
      }
      if (prior) {
        if (prior.reporterId !== owner) throw new InputError('Correction already exists.', 409);
        return { id, status: prior.status };
      }
      if (typeof body?.destinationId !== 'string' || !kinds.has(body.kind)) throw new InputError('Choose a destination and correction type.');
      destination(body.destinationId);
      const detail = typeof body.detail === 'string' ? body.detail.trim() : '';
      if (detail.length < 8 || detail.length > 1000) throw new InputError('Describe the correction in 8–1,000 characters.');
      let sourceUrl = null;
      if (body.sourceUrl) {
        try {
          if (typeof body.sourceUrl !== 'string' || body.sourceUrl.length > 500) throw new Error();
          const url = new URL(body.sourceUrl);
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
          sourceUrl = url.href;
        } catch {
          throw new InputError('Enter a valid source URL.');
        }
      }
      if (pending.get(owner, body.destinationId, body.kind)) throw new InputError('A suggestion of this type is already awaiting review.', 409);
      insert.run(id, body.destinationId, owner, body.kind, detail, sourceUrl, new Date().toISOString());
      return { id, status: 'pending' };
    },
  };
}
