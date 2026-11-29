import { randomUUID } from 'node:crypto';

export function createCommunityOperations(db, { ensure, str, idOf, uuidPattern, find, decode, social }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS listing_inquiries (
      id TEXT PRIMARY KEY, listing TEXT NOT NULL, owner TEXT NOT NULL, sender TEXT NOT NULL,
      message TEXT NOT NULL, reply_email TEXT NOT NULL, created TEXT NOT NULL, resolved INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS inquiries_owner ON listing_inquiries(owner,created);
    CREATE INDEX IF NOT EXISTS inquiries_sender ON listing_inquiries(sender,created);
    CREATE TABLE IF NOT EXISTS appeals (
      kind TEXT NOT NULL, target TEXT NOT NULL, owner TEXT NOT NULL, reason TEXT NOT NULL,
      created TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY(kind,target)
    );
    CREATE TABLE IF NOT EXISTS closed_accounts (id TEXT PRIMARY KEY, choice TEXT NOT NULL, closed TEXT NOT NULL);
  `);
  const isAdmin = account => account.profile.activeRole === 'admin';
  const appealKinds = ['posts', 'comments', 'places', 'listings', 'reviews', 'updates', 'questions', 'replies'];
  const closed = db.prepare('SELECT 1 FROM closed_accounts WHERE id=?');
  const isClosed = id => Boolean(closed.get(id));
  const finishInquiry = db.prepare('UPDATE listing_inquiries SET resolved=? WHERE id=? AND owner=?');
  const createInquiry = db.prepare('INSERT INTO listing_inquiries VALUES (?,?,?,?,?,?,?,0)');
  const getAppeal = db.prepare('SELECT * FROM appeals WHERE kind=? AND target=?');

  function mutate(scope, kind, id, body, account, method) {
    const owner = account.profile.id;
    const date = new Date().toISOString();
    if (scope === 'public' && kind === 'inquiries') {
      ensure(method === 'PUT', 'Invalid listing action.');
      const listing = find.get('listings', idOf(id, uuidPattern));
      ensure(listing && listing.owner !== owner && !isClosed(listing.owner) && !social.hidden('listings', id) && !social.related(owner, listing.owner) &&
        !['paused', 'draft'].includes(decode(listing).status), 'This listing is unavailable.', 404);
      const email = str(body.email, 254, true);
      ensure(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email), 'Enter a valid email address.');
      ensure(db.prepare('SELECT count(*) AS n FROM listing_inquiries WHERE sender=? AND created>?').get(owner,
        new Date(Date.now() - 86_400_000).toISOString()).n < 15, 'You reached today’s inquiry limit.', 429);
      createInquiry.run(randomUUID(), id, listing.owner, owner, str(body.message, 900, true), email, date);
      return true;
    }
    if (scope === 'me' && kind === 'inquiryStatus') {
      ensure(method === 'PUT' && typeof body.resolved === 'boolean', 'Choose an inquiry status.');
      ensure(finishInquiry.run(body.resolved ? 1 : 0, idOf(id, uuidPattern), owner).changes, 'Inquiry not found.', 404);
      return true;
    }
    if (scope === 'public' && kind === 'appeals') {
      ensure(method === 'PUT' && appealKinds.includes(body.kind), 'Choose an item to appeal.');
      const row = find.get(body.kind, idOf(id));
      ensure(row && social.hidden(body.kind, id), 'This decision cannot be appealed.', 404);
      if (body.action) {
        ensure(isAdmin(account), 'Only a moderator can decide an appeal.', 403);
        ensure(['restore', 'uphold'].includes(body.action) && getAppeal.get(body.kind, id)?.state === 'pending', 'Choose a pending appeal.');
        if (body.action === 'restore') social.mutate('public', 'moderation', id, { kind: body.kind, action: 'restore' }, account, 'PUT');
        db.prepare('UPDATE appeals SET state=? WHERE kind=? AND target=?').run(body.action === 'restore' ? 'restored' : 'upheld', body.kind, id);
      } else {
        ensure(row.owner === owner, 'Only the content owner can request review.', 403);
        ensure(!getAppeal.get(body.kind, id), 'This decision already has a review request.', 409);
        db.prepare("INSERT INTO appeals VALUES (?,?,?,?,?,'pending')").run(body.kind, id, owner, str(body.reason, 900, true), date);
      }
      return true;
    }
    return false;
  }

  function states(account) {
    const owner = account.profile.id;
    const reports = db.prepare(`SELECT r.kind,r.target,r.reason,r.created_at AS created,
      CASE WHEN coalesce(m.hidden,0)=1 THEN 'Removed' WHEN r.reviewed=1 THEN 'Reviewed' ELSE 'Pending' END AS state
      FROM content_reports r LEFT JOIN moderated_content m ON m.kind=r.kind AND m.target=r.target
      WHERE r.reporter=? ORDER BY r.created_at DESC LIMIT 150`).all(owner);
    const removed = db.prepare(`SELECT r.kind,r.id AS target,r.data,a.state
      FROM records r JOIN moderated_content m ON m.kind=r.kind AND m.target=r.id
      LEFT JOIN appeals a ON a.kind=r.kind AND a.target=r.id WHERE r.owner=? AND m.hidden=1
      ORDER BY r.rowid DESC LIMIT 150`).all(owner).map(({ kind, target, data, state }) => {
        const item = JSON.parse(data);
        return { kind, target, state, title: item.title ?? item.caption?.slice(0, 100) ?? item.text?.slice(0, 100) ?? 'Content' };
      });
    const appeals = isAdmin(account) ? db.prepare("SELECT kind,target,reason,created,state FROM appeals WHERE state='pending' ORDER BY created LIMIT 100").all() : [];
    return { reports, removed, appeals };
  }

  function inquiries(account) {
    return db.prepare(`SELECT i.*, json_extract(r.data, '$.title') AS title
      FROM listing_inquiries i LEFT JOIN records r ON r.kind='listings' AND r.id=i.listing
      WHERE i.owner=? ORDER BY created DESC LIMIT 200`).all(account.profile.id);
  }

  function exportData(account) {
    const id = account.profile.id;
    return {
      version: 1, exportedAt: new Date().toISOString(), profile: account.profile,
      published: db.prepare('SELECT kind,data FROM records WHERE owner=?').all(id).map(row => ({ kind: row.kind, data: decode(row) })),
      private: db.prepare('SELECT kind,id,data FROM private WHERE owner=?').all(id).map(row => ({ id: row.id, kind: row.kind, data: decode(row) })),
      reports: states(account).reports, sentInquiries: db.prepare('SELECT listing,message,reply_email,created FROM listing_inquiries WHERE sender=?').all(id),
    };
  }

  function closeAccount(account, body) {
    const id = account.profile.id;
    ensure(body.confirmation === 'CLOSE' && ['keep', 'remove'].includes(body.choice), 'Confirm how to handle your public stories.');
    if (isClosed(id)) return { closed: true };
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO closed_accounts VALUES (?,?,?)').run(id, body.choice, new Date().toISOString());
      db.prepare('DELETE FROM private WHERE owner=?').run(id);
      db.prepare("DELETE FROM private WHERE kind IN ('following','mutedAuthors') AND id=?").run(id);
      db.prepare('DELETE FROM journey_shares WHERE owner=?').run(id);
      db.prepare('DELETE FROM guide_editors WHERE editor=? OR manager=?').run(id, id);
      db.prepare('DELETE FROM account_blocks WHERE owner=? OR target=?').run(id, id);
      db.prepare('DELETE FROM account_handles WHERE owner=?').run(id);
      db.prepare('DELETE FROM editorial_requests WHERE owner=?').run(id);
      db.prepare('DELETE FROM activity_read WHERE owner=?').run(id);
      db.prepare('DELETE FROM activity_preferences WHERE owner=?').run(id);
      db.prepare('DELETE FROM content_reports WHERE reporter=?').run(id);
      db.prepare('DELETE FROM listing_inquiries WHERE sender=? OR owner=?').run(id, id);
      db.prepare('DELETE FROM appeals WHERE owner=?').run(id);
      const author = { id, fullName: 'Former traveler', username: 'former_' + id.slice(0, 8), avatarUrl: '',
        homeCity: '', bio: '', activeRole: 'traveler', languagesSpoken: [] };
      db.prepare('UPDATE authors SET profile=? WHERE id=?').run(JSON.stringify(author), id);
      db.prepare("UPDATE records SET owner='' WHERE kind='places' AND owner=?").run(id);
      db.prepare("DELETE FROM records WHERE kind='listings' AND owner=?").run(id);
      if (body.choice === 'remove') {
        db.prepare("DELETE FROM records WHERE kind='comments' AND parent IN (SELECT id FROM records WHERE kind='posts' AND owner=?)").run(id);
        db.prepare("DELETE FROM records WHERE kind='replies' AND parent IN (SELECT id FROM records WHERE kind='questions' AND owner=?)").run(id);
        db.prepare("DELETE FROM records WHERE kind!='places' AND owner=?").run(id);
      } else {
        // Scheduled stories have never been public.
        db.prepare("DELETE FROM records WHERE kind='posts' AND owner=? AND json_extract(data,'$.scheduledAt') IS NOT NULL").run(id);
      }
      db.exec('UPDATE revisions SET value=value+1; UPDATE catalogue_revision SET value=value+1; COMMIT');
      return { closed: true };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return { mutate, states, inquiries, isClosed, exportData, closeAccount };
}
