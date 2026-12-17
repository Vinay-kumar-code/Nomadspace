const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const handlePattern = /^[a-z0-9_]{3,24}$/i;
const targetKinds = ['posts', 'comments', 'listings', 'reviews', 'questions', 'updates'];
const activityKinds = ['replies', 'mentions', 'updates'];
const requestStates = ['pending', 'approved', 'rejected', 'revoked'];
const listingStates = ['draft', 'published', 'paused'];
const priceBases = ['Per person', 'Per group', 'Per night'];
const reasons = ['Spam', 'Inaccurate or unsafe information', 'Harassment', 'Other'];

export function createSocialFeatures(db, { InputError }) {
  const ensure = (condition, message, status = 400) => {
    if (!condition) throw new InputError(message, status);
  };
  function field(value, max, required = false) {
    if (value == null && !required) return '';
    ensure(typeof value === 'string' && value.length <= max && (!required || value.trim()), 'Check the required fields and their lengths.');
    return value.trim();
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS account_blocks (
      owner TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY(owner, target)
    );
    CREATE INDEX IF NOT EXISTS account_blocks_target ON account_blocks(target,owner);
    CREATE TABLE IF NOT EXISTS account_handles (
      handle TEXT PRIMARY KEY COLLATE NOCASE, owner TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS account_handles_owner ON account_handles(owner);
    CREATE TABLE IF NOT EXISTS content_reports (
      reporter TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, reason TEXT NOT NULL,
      detail TEXT NOT NULL, created_at TEXT NOT NULL, reviewed INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(reporter,kind,target)
    );
    CREATE TABLE IF NOT EXISTS moderated_content (
      kind TEXT NOT NULL, target TEXT NOT NULL, hidden INTEGER NOT NULL, PRIMARY KEY(kind,target)
    );
    CREATE TABLE IF NOT EXISTS accepted_answers (
      question_id TEXT PRIMARY KEY, reply_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS editorial_requests (
      kind TEXT NOT NULL, owner TEXT NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL,
      data TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(kind,owner,target)
    );
    CREATE TABLE IF NOT EXISTS moderation_log (
      actor TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS activity_read (
      owner TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(owner,id)
    );
    CREATE TABLE IF NOT EXISTS activity_preferences (
      owner TEXT PRIMARY KEY, preferences TEXT NOT NULL
    );
  `);

  const getRecord = db.prepare('SELECT * FROM records WHERE kind=? AND id=?');
  const getAuthor = db.prepare('SELECT profile FROM authors WHERE id=?');
  const handleOwner = db.prepare('SELECT owner FROM account_handles WHERE handle=?');
  const putHandle = db.prepare('INSERT OR IGNORE INTO account_handles VALUES (?,?)');
  const hasBlock = db.prepare('SELECT 1 FROM account_blocks WHERE owner=? AND target=?');
  const existsModeration = db.prepare('SELECT hidden FROM moderated_content WHERE kind=? AND target=?');
  const readRequest = db.prepare('SELECT * FROM editorial_requests WHERE kind=? AND owner=? AND target=?');
  const changeRequest = db.prepare(`INSERT INTO editorial_requests VALUES (?,?,?,?,?,?)
    ON CONFLICT(kind,owner,target) DO UPDATE SET status=excluded.status,data=excluded.data,updated_at=excluded.updated_at`);
  const log = db.prepare('INSERT INTO moderation_log VALUES (?,?,?,?,?)');
  const accepted = db.prepare('SELECT reply_id FROM accepted_answers WHERE question_id=?');
  const decode = row => row ? JSON.parse(row.data) : undefined;
  const authorData = id => JSON.parse(getAuthor.get(id)?.profile ?? 'null');

  const handles = db.prepare(`SELECT id, lower(json_extract(profile,'$.username')) AS handle
    FROM authors WHERE json_type(profile,'$.username')='text' ORDER BY rowid`);
  for (const row of handles.iterate()) if (handlePattern.test(row.handle)) putHandle.run(row.handle, row.id);

  function reserveHandle(owner, value) {
    const handle = field(value, 24, true).toLowerCase();
    ensure(handlePattern.test(handle), 'Use 3 to 24 letters, numbers, or underscores.');
    const previous = handleOwner.get(handle);
    ensure(!previous || previous.owner === owner, 'That username is already in use.', 409);
    ensure(previous || db.prepare('SELECT count(*) AS total FROM account_handles WHERE owner=?').get(owner).total < 32,
      'This account has reached its username change limit.', 409);
    putHandle.run(handle, owner);
    return handle;
  }

  function related(a, b) {
    return Boolean(a && b && a !== b && (hasBlock.get(a, b) || hasBlock.get(b, a)));
  }

  function hidden(kind, id) {
    return existsModeration.get(kind, id)?.hidden === 1;
  }

  function acceptedAnswer(id) {
    const reply = accepted.get(id)?.reply_id;
    return reply && getRecord.get('replies', reply) ? reply : undefined;
  }

  function isVerified(profile) {
    const saved = readRequest.get('guide', profile.id, 'current');
    if (!saved) return profile.isVerifiedGuide === true;
    const expiresAt = decode(saved)?.expiresAt;
    return saved.status === 'approved' && typeof expiresAt === 'string' && expiresAt > new Date().toISOString();
  }

  function author(profile, { reserve = false } = {}) {
    const preferred = profile.username.toLowerCase();
    const owner = handleOwner.get(preferred)?.owner;
    let username = preferred;
    if (!handlePattern.test(preferred) || (owner && owner !== profile.id)) {
      username = `traveler_${profile.id.replaceAll('-', '').slice(0, 15)}`;
    }
    if (reserve) reserveHandle(profile.id, username);
    const visibility = profile.publicFields;
    return {
      ...profile,
      username,
      homeCity: visibility?.includes('homeCity') ? profile.homeCity : '',
      bio: visibility?.includes('bio') ? profile.bio : '',
      languagesSpoken: visibility?.includes('languagesSpoken') ? profile.languagesSpoken : [],
      isVerifiedGuide: isVerified(profile),
    };
  }

  function mentionReferences(text, previous = []) {
    const handles = new Set(Array.from(text.matchAll(/(?:^|[^\p{L}\p{N}_@])@([a-z\d_]{3,24})(?![a-z\d_])/giu), item => item[1].toLowerCase()));
    return [...handles].slice(0, 20).flatMap(handle => {
      const id = previous.find(mention => mention.handle === handle)?.id ?? handleOwner.get(handle)?.owner;
      return id ? [{ handle, id }] : [];
    });
  }

  function photoDescriptions(value, count, previous = []) {
    if (value === undefined) return previous.slice(0, count);
    ensure(Array.isArray(value) && value.length <= count, 'Add one description per photo.');
    return value.map(text => field(text, 160));
  }

  function date(value) {
    const text = field(value, 10);
    if (!text) return undefined;
    const parsed = new Date(`${text}T00:00:00Z`);
    ensure(/^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(+parsed) && parsed.toISOString().slice(0, 10) === text, 'Choose a valid date.');
    return text;
  }

  function listingFields(body, previous) {
    const status = body.status ?? previous?.status ?? 'published';
    ensure(listingStates.includes(status), 'Choose a listing status.');
    let tourDetails;
    if (body.category === 'Tour package') {
      const details = body.tourDetails ?? previous?.tourDetails ?? {};
      ensure(details && typeof details === 'object' && !Array.isArray(details), 'Check the tour details.');
      const { departureDate, meetingPoint, priceBasis, included, accessibility } = details;
      ensure(!priceBasis || priceBases.includes(priceBasis), 'Choose a price basis.');
      const departures = details.departures ?? previous?.tourDetails?.departures ?? [];
      ensure(Array.isArray(departures) && departures.length <= 30, 'Add up to 30 upcoming departure dates.');
      const slots = departures.map(slot => {
        ensure(slot && typeof slot === 'object' && Number.isInteger(slot.seats) && slot.seats >= 0 && slot.seats <= 250, 'Enter seats from 0 to 250.');
        const day = date(slot.date);
        ensure(day, 'Enter a departure date.');
        return { date: day, seats: slot.seats };
      }).sort((first, second) => first.date.localeCompare(second.date));
      ensure(new Set(slots.map(slot => slot.date)).size === slots.length, 'List each departure date once.');
      tourDetails = { departureDate: date(departureDate), departures: slots, meetingPoint: field(meetingPoint, 150),
        priceBasis: priceBasis || undefined, included: field(included, 600), accessibility: field(accessibility, 300) };
    }
    return { status, tourDetails };
  }

  function admin(account) {
    ensure(account.profile.activeRole === 'admin', 'This action requires a moderator.', 403);
  }

  function saveRequest(kind, owner, target, status, data, time = new Date().toISOString()) {
    changeRequest.run(kind, owner, target, status, JSON.stringify(data), time);
  }

  function requestDecision(row, status, actor) {
    ensure(row, 'This request is unavailable.', 404);
    saveRequest(row.kind, row.owner, row.target, status, decode(row));
    log.run(actor, row.kind, row.target, status, new Date().toISOString());
  }

  function mutate(scope, kind, id, body, account, method) {
    const owner = account.profile.id;
    const now = new Date().toISOString();
    if (scope === 'me') {
      if (kind === 'handle') { ensure(method === 'PUT' && id === 'current', 'Invalid profile action.'); reserveHandle(owner, body.username); return true; }
      if (kind === 'blockedAuthors') {
        ensure(uuid.test(id) && id !== owner, 'Choose another account.');
        if (method === 'DELETE') db.prepare('DELETE FROM account_blocks WHERE owner=? AND target=?').run(owner, id);
        else {
          ensure(getAuthor.get(id), 'Account not found.', 404);
          db.prepare('INSERT OR IGNORE INTO account_blocks VALUES (?,?)').run(owner, id);
          db.prepare("DELETE FROM private WHERE kind='following' AND ((owner=? AND id=?) OR (owner=? AND id=?))").run(owner, id, id, owner);
        }
        return true;
      }
      if (kind === 'activityRead') {
        ensure(method === 'PUT' && /^[a-z\d-]{1,80}$/i.test(id), 'Invalid activity.');
        ensure(activity(account, { includeRead: true }).some(item => item.id === id), 'Activity unavailable.', 404);
        db.prepare('INSERT OR IGNORE INTO activity_read VALUES (?,?)').run(owner, id);
        return true;
      }
      if (kind === 'activityPreferences') {
        ensure(method === 'PUT' && id === 'current' && Array.isArray(body.types) &&
          body.types.every(type => activityKinds.includes(type)), 'Choose which activity to show.');
        db.prepare(`INSERT INTO activity_preferences VALUES (?,?) ON CONFLICT(owner)
          DO UPDATE SET preferences=excluded.preferences`).run(owner, JSON.stringify([...new Set(body.types)]));
        return true;
      }
      return false;
    }
    if (scope !== 'public') return false;
    if (kind === 'acceptedAnswers') {
      const question = getRecord.get('questions', id);
      ensure(question?.owner === owner, 'Only the question author can choose an answer.', 403);
      if (method === 'DELETE') db.prepare('DELETE FROM accepted_answers WHERE question_id=?').run(id);
      else {
        const reply = getRecord.get('replies', field(body.replyId, 36, true));
        ensure(reply?.parent === id && !related(owner, reply.owner), 'Choose an answer to this question.');
        db.prepare(`INSERT INTO accepted_answers VALUES (?,?) ON CONFLICT(question_id)
          DO UPDATE SET reply_id=excluded.reply_id`).run(id, reply.id);
      }
      return true;
    }
    if (kind === 'reports' || kind === 'moderation') {
      ensure(method === 'PUT' && targetKinds.includes(body.kind), 'Choose a supported content type.');
      if (kind === 'reports') {
        ensure(getRecord.get(body.kind, id), 'This content is unavailable.', 404);
        ensure(reasons.includes(body.reason), 'Choose a report reason.');
        db.prepare('INSERT OR IGNORE INTO content_reports VALUES (?,?,?,?,?,?,0)').run(owner, body.kind, id, body.reason, field(body.detail, 500), now);
      } else {
        admin(account);
        ensure(['hide', 'restore', 'dismiss'].includes(body.action), 'Choose a moderation action.');
        ensure(body.action === 'dismiss' || getRecord.get(body.kind, id), 'This content is unavailable.', 404);
        if (body.action !== 'dismiss') db.prepare(`INSERT INTO moderated_content VALUES (?,?,?) ON CONFLICT(kind,target)
          DO UPDATE SET hidden=excluded.hidden`).run(body.kind, id, body.action === 'hide' ? 1 : 0);
        db.prepare('UPDATE content_reports SET reviewed=1 WHERE kind=? AND target=?').run(body.kind, id);
        log.run(owner, body.kind, id, body.action, now);
      }
      return true;
    }
    if (kind === 'guideApplications') {
      ensure(method === 'PUT' && id === owner && account.profile.activeRole === 'local_guide', 'Only guide accounts can apply.', 403);
      const saved = readRequest.get('guide', owner, 'current');
      ensure(saved?.status !== 'pending' && !isVerified(account.profile), 'Verification is already in progress or active.', 409);
      saveRequest('guide', owner, 'current', 'pending', { evidence: field(body.evidence, 1200, true) }, now);
      return true;
    }
    if (kind === 'guideDecisions') {
      admin(account);
      ensure(method === 'PUT' && uuid.test(id) && requestStates.slice(1).includes(body.status), 'Choose a verification decision.');
      const saved = readRequest.get('guide', id, 'current');
      ensure(saved && (body.status === 'revoked' ? saved.status === 'approved' : saved.status === 'pending'), 'This request has already been reviewed.', 409);
      const expiresAt = body.status === 'approved' ? new Date(Date.now() + 365 * 86_400_000).toISOString() : undefined;
      saveRequest('guide', id, 'current', body.status, { ...decode(saved), expiresAt }, now);
      log.run(owner, 'guide', id, body.status, now);
      return true;
    }
    if (kind === 'managerClaims' || kind === 'managerDecisions' || kind === 'managerTransfers') {
      const place = getRecord.get('places', id);
      ensure(method === 'PUT' && place, 'This destination is unavailable.', 404);
      const assign = db.prepare("UPDATE records SET owner=? WHERE kind='places' AND id=?");
      if (kind === 'managerClaims') {
        ensure(account.profile.activeRole === 'destination_manager' && !place.owner, 'Only destination managers can claim an unassigned page.', 403);
        ensure(readRequest.get('claim', owner, id)?.status !== 'pending', 'This claim is awaiting review.', 409);
        saveRequest('claim', owner, id, 'pending', { evidence: field(body.evidence, 1200, true), placeName: decode(place).name }, now);
      } else if (kind === 'managerDecisions') {
        admin(account);
        ensure(uuid.test(body.accountId) && ['approved', 'rejected'].includes(body.status), 'Choose a claim decision.');
        const request = readRequest.get('claim', body.accountId, id);
        ensure(request?.status === 'pending', 'This claim has already been reviewed.', 409);
        if (body.status === 'approved') {
          ensure(!place.owner, 'The destination already has a manager.', 409);
          assign.run(body.accountId, id);
        }
        requestDecision(request, body.status, owner);
      } else if (body.accept === true) {
        const request = readRequest.get('transfer', owner, id);
        ensure(request?.status === 'pending' && place.owner === decode(request).from &&
          account.profile.activeRole === 'destination_manager', 'This transfer is unavailable.', 409);
        assign.run(owner, id);
        requestDecision(request, 'approved', owner);
      } else {
        ensure(place.owner === owner && body.accountId !== owner, 'Only the current manager can offer a transfer.', 403);
        ensure(uuid.test(body.accountId) && authorData(body.accountId)?.activeRole === 'destination_manager', 'Choose a destination manager account.');
        saveRequest('transfer', body.accountId, id, 'pending', { from: owner, placeName: decode(place).name }, now);
      }
      return true;
    }
    return false;
  }

  function preferences(owner) {
    const row = db.prepare('SELECT preferences FROM activity_preferences WHERE owner=?').get(owner);
    return row ? JSON.parse(row.preferences) : [];
  }

  function activity(account, { includeRead = false } = {}) {
    const owner = account.profile.id;
    const types = preferences(owner);
    if (!types.length) return [];
    const read = new Set(db.prepare('SELECT id FROM activity_read WHERE owner=?').all(owner).map(row => row.id));
    const cutoff = new Date(Date.now() - 90 * 86_400_000).toISOString();
    const rows = db.prepare(`
      SELECT 'mentions' AS activity_kind, r.* FROM records r
      WHERE r.kind IN ('posts','comments') AND EXISTS (SELECT 1 FROM json_each(r.data,'$.mentions') m WHERE json_extract(m.value,'$.id')=?)
      UNION ALL
      SELECT 'replies', r.* FROM records r JOIN records parent ON
      (r.kind='comments' AND parent.kind='comments' AND parent.id=json_extract(r.data,'$.replyTo')) OR
      (r.kind='comments' AND json_extract(r.data,'$.replyTo') IS NULL AND parent.kind='posts' AND parent.id=r.parent) OR
        (r.kind='replies' AND parent.kind='questions' AND parent.id=r.parent)
      WHERE parent.owner=?
      UNION ALL
      SELECT 'updates', r.* FROM records r JOIN private p ON p.kind='followedPlaces' AND p.id=r.parent
      WHERE r.kind='updates' AND p.owner=?
    `).all(owner, owner, owner);
    const grouped = new Map();
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(new Date());
    for (const row of rows) {
      if (!types.includes(row.activity_kind) || row.owner === owner || related(owner, row.owner) || hidden(row.kind, row.id)) continue;
      const document = decode(row);
      if (document.deleted || document.scheduledAt || document.createdAt < cutoff ||
          (row.kind === 'comments' && (!getRecord.get('posts', row.parent) || hidden('posts', row.parent))) ||
          (row.kind === 'replies' && hidden('questions', row.parent)) ||
          (row.kind === 'updates' && ((document.startsOn && document.startsOn > today) || (document.endsOn && document.endsOn < today)))) continue;
      const id = `${row.kind}-${row.id}`;
      if (read.has(id) && !includeRead) continue;
      const postId = row.kind === 'posts' ? row.id : row.kind === 'comments' ? row.parent : undefined;
      const destinationId = row.kind === 'updates' ? row.parent : undefined;
      grouped.set(id, { id, kind: row.activity_kind, authorName: authorData(row.owner)?.fullName || 'Traveler',
        title: document.title || (row.kind === 'replies' ? decode(getRecord.get('questions', row.parent))?.title ?? 'Your travel question' : 'A travel story'),
        createdAt: document.createdAt, read: read.has(id), postId, destinationId });
    }
    return [...grouped.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100);
  }

  function snapshotFields(account) {
    if (!account) return {};
    const owner = account.profile.id;
    const isAdmin = account.profile.activeRole === 'admin';
    const requests = (isAdmin
      ? db.prepare('SELECT * FROM editorial_requests ORDER BY updated_at DESC LIMIT 150').all()
      : db.prepare('SELECT * FROM editorial_requests WHERE owner=? ORDER BY updated_at DESC LIMIT 50').all(owner))
      .map(row => ({
        accountId: row.owner, accountName: authorData(row.owner)?.fullName || 'Traveler',
        target: row.target, kind: row.kind, status: row.status, updatedAt: row.updated_at, ...decode(row),
      }));
    const reports = isAdmin ? db.prepare('SELECT * FROM content_reports ORDER BY reviewed,created_at DESC LIMIT 100').all().map(row => ({
      kind: row.kind, target: row.target, reason: row.reason, detail: row.detail, createdAt: row.created_at,
      reporter: row.reporter, reviewed: row.reviewed === 1, hidden: hidden(row.kind, row.target),
      title: (() => {
        const document = decode(getRecord.get(row.kind, row.target));
        return document?.caption ?? document?.title ?? document?.text ?? 'Unavailable content';
      })(),
    })) : undefined;
    return {
      activityPreferences: preferences(owner), activity: activity(account, { includeRead: true }),
      guideApplications: requests.filter(request => request.kind === 'guide'),
      managerClaims: requests.filter(request => request.kind !== 'guide'),
      reports,
      blockedAuthors: db.prepare('SELECT target FROM account_blocks WHERE owner=?').all(owner).map(row => (
        { id: row.target, name: authorData(row.target)?.fullName ?? 'Traveler' }
      )),
    };
  }

  return { acceptedAnswer, author, hidden, isVerified, listingFields, mentionReferences, mutate, photoDescriptions, related, reserveHandle, snapshotFields };
}
