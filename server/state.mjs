import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DESTINATION_HUBS } from '../src/data/destinations.ts';
import { createJourneyFeatures } from './journeyFeatures.mjs';
import { applyCatalogueCorrections, createDiscovery } from './discoveryFeatures.mjs';
import { createSocialFeatures } from './socialFeatures.mjs';
import { createCommunityOperations } from './communityOperations.mjs';
import { createAuth } from './auth.mjs';

export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function ensure(condition, message, status) {
  if (!condition) throw new InputError(message, status);
}

function str(value, max, required = false) {
  if (value == null && !required) return '';
  ensure(typeof value === 'string' && value.length <= max && (!required || value.trim()), 'Check the required fields and their lengths.');
  return value.trim();
}

function number(value, min, max, fallback) {
  if (value == null && fallback !== undefined) return fallback;
  ensure(typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max, 'Enter a valid number.');
  return value;
}

function enumValue(value, choices) {
  ensure(choices.includes(value), 'Choose a supported option.');
  return value;
}

export const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const idPattern = /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|dest-[a-z0-9-]{1,80})$/i;
const mediaPrefix = '/media/uploads/';
const uploadPathPattern = /^\/media\/uploads\/[a-f\d-]{36}$/i;
const stockMedia = new Set(DESTINATION_HUBS.flatMap(place => [place.coverImage, ...place.galleryImages]));
const stickers = ['Mountains', 'Beach day', 'Food stop', 'Heritage', 'On the road', 'Hidden gem'];
const starterPlaces = new Map(DESTINATION_HUBS.map(place => [place.id, place]));
const roles = ['traveler', 'local_guide', 'business', 'destination_manager'];

function idOf(value, pattern = idPattern) {
  ensure(typeof value === 'string' && pattern.test(value), 'Invalid item ID.');
  return value;
}

function httpsUrl(value) {
  const string = str(value, 2048);
  if (!string) return '';
  let url;
  try { url = new URL(string); } catch { throw new InputError('Enter a valid HTTPS URL.'); }
  ensure(url.protocol === 'https:' && !url.username && !url.password, 'Use an HTTPS URL without credentials.');
  return url.href;
}

function trimMeta(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function principal(user) {
  const meta = user.user_metadata ?? {};
  const details = meta.safarnama_profile ?? {};
  const account = meta.account_type ?? meta.role;
  const role = user.app_metadata?.role === 'admin' ? 'admin' : roles.includes(account) ? account : 'traveler';
  let avatar = '';
  const rawAvatar = details.avatarUrl ?? meta.avatar_url ?? meta.picture;
  if (typeof rawAvatar === 'string' && uploadPathPattern.test(rawAvatar.trim())) avatar = rawAvatar.trim();
  else {
    try { avatar = httpsUrl(rawAvatar); } catch { /* Ignore unusable old avatar URLs. */ }
  }
  return {
    assigned: Array.isArray(user.app_metadata?.managed_destination_ids) ? user.app_metadata.managed_destination_ids : [],
    profile: {
      id: idOf(user.id, uuidPattern), fullName: trimMeta(details.fullName ?? meta.full_name ?? meta.name, 80) || 'Traveler',
      username: trimMeta(details.username ?? meta.username, 24) || `traveler_${user.id.slice(0, 8)}`,
      avatarUrl: avatar, homeCity: trimMeta(details.homeCity, 80), bio: trimMeta(details.bio, 240), activeRole: role,
      isVerifiedGuide: user.app_metadata?.verified_guide === true,
      publicFields: Array.isArray(details.publicFields) ? details.publicFields.filter(field => ['homeCity', 'bio', 'languagesSpoken'].includes(field)) : [],
      guideCircuits: [], languagesSpoken: Array.isArray(details.languagesSpoken) ? details.languagesSpoken.slice(0, 8).map(value => trimMeta(value, 40)).filter(Boolean) : [],
      credibilityScore: 0, passportStampsCount: 0, visitedStates: [],
      stats: { tripsCompleted: 0, spotsSaved: 0, contributions: 0 },
    },
  };
}

function discoveryDate(value) {
  const day = str(value, 10);
  if (!day) return '';
  const parsed = new Date(`${day}T00:00:00.000Z`);
  ensure(/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === day, 'Enter a valid calendar date.');
  return day;
}

function guideFacts(value) {
  if (value === null) return undefined;
  ensure(typeof value === 'object' && !Array.isArray(value), 'Enter valid destination facts.');
  const sourceUrl = httpsUrl(value.sourceUrl);
  const checkedOn = discoveryDate(value.checkedOn);
  const todayInIndia = new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);
  ensure(sourceUrl && checkedOn && checkedOn <= todayInIndia, 'Add a source and the date you checked the travel facts.');
  return {
    sourceUrl, checkedOn, hours: str(value.hours, 180), fees: str(value.fees, 180),
    permits: str(value.permits, 180), accessibility: str(value.accessibility, 180), arrival: str(value.arrival, 180),
    stepFreeEntrance: str(value.stepFreeEntrance, 180), pathSurface: str(value.pathSurface, 180),
    accessibleToilets: str(value.accessibleToilets, 180),
    visitMinutes: number(value.visitMinutes, 5, 1440, null) ?? undefined,
  };
}

export function createState(dataDirectory, assetDirectory) {
  const db = new DatabaseSync(join(dataDirectory, 'safarnama.sqlite'));
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS records (
      kind TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL, parent TEXT NOT NULL DEFAULT '',
      data TEXT NOT NULL, PRIMARY KEY(kind,id)
    );
    CREATE INDEX IF NOT EXISTS records_parent ON records(kind,parent);
    CREATE INDEX IF NOT EXISTS records_owner ON records(owner);
    CREATE INDEX IF NOT EXISTS scheduled_posts ON records(json_extract(data,'$.scheduledAt')) WHERE kind='posts';
    CREATE TABLE IF NOT EXISTS private (
      owner TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(owner,kind,id)
    );
    CREATE INDEX IF NOT EXISTS private_targets ON private(kind,id);
    CREATE TABLE IF NOT EXISTS authors (id TEXT PRIMARY KEY, profile TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS media (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS destination_photos (path TEXT PRIMARY KEY, webp BLOB NOT NULL, mime TEXT NOT NULL DEFAULT 'image/webp');
    CREATE TABLE IF NOT EXISTS media_refs (
      kind TEXT NOT NULL, record_id TEXT NOT NULL, media_id TEXT NOT NULL REFERENCES media(id),
      PRIMARY KEY(kind,record_id,media_id),
      FOREIGN KEY(kind,record_id) REFERENCES records(kind,id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS media_refs_files ON media_refs(media_id);
    CREATE TABLE IF NOT EXISTS revisions (id INTEGER PRIMARY KEY CHECK(id = 1), value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS data_migrations (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS guide_history (
      id TEXT PRIMARY KEY, place TEXT NOT NULL, edited TEXT NOT NULL, data TEXT NOT NULL, cover_file TEXT
    );
    CREATE INDEX IF NOT EXISTS guide_history_place ON guide_history(place,edited);
    CREATE TABLE IF NOT EXISTS guide_editors (
      place TEXT NOT NULL, editor TEXT NOT NULL, manager TEXT NOT NULL, PRIMARY KEY(place,editor)
    );
    INSERT OR IGNORE INTO revisions VALUES (1,0);
    CREATE TABLE IF NOT EXISTS catalogue_revision (id INTEGER PRIMARY KEY CHECK(id=1), value INTEGER NOT NULL);
    INSERT OR IGNORE INTO catalogue_revision VALUES (1,0);
  `);
  try { db.exec("ALTER TABLE destination_photos ADD COLUMN mime TEXT NOT NULL DEFAULT 'image/webp'"); } catch { /* Column already exists. */ }

  const seedPlace = db.prepare("INSERT OR IGNORE INTO records (kind,id,owner,data) VALUES ('places',?,'',?)");
  const readPlace = db.prepare("SELECT data FROM records WHERE kind='places' AND id=?");
  const updatePlace = db.prepare("UPDATE records SET data=? WHERE kind='places' AND id=?");
  const hasPhoto = db.prepare('SELECT 1 FROM destination_photos WHERE path=?');
  const seedPhoto = db.prepare('INSERT INTO destination_photos (path,webp,mime) VALUES (?,?,?)');
  const readPhoto = db.prepare('SELECT webp, mime FROM destination_photos WHERE path=?');
  function loadBundledAsset(assetPath) {
    try { return readFileSync(join(assetDirectory, assetPath.slice(1))); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // The development backend can run before Vite has built dist.
      return readFileSync(new URL('../public' + assetPath, import.meta.url));
    }
  }
  function detectImageMime(assetPath, bytes) {
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
    if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
    throw new Error(`Invalid bundled destination photo: ${assetPath}`);
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    let imported = 0;
    const catalogueMigration = 'catalogue-corrections-v1';
    const amendCatalogue = !db.prepare('SELECT 1 FROM data_migrations WHERE id=?').get(catalogueMigration);
    for (const place of DESTINATION_HUBS) {
      const added = seedPlace.run(place.id, JSON.stringify(place)).changes;
      imported += Number(added);
      const assetPaths = [place.coverImage, ...(place.galleryPhotos?.map(photo => photo.src) ?? [])].filter(Boolean);
      for (const assetPath of assetPaths) {
        if (!assetPath.startsWith('/media/') || hasPhoto.get(assetPath)) continue;
        const bytes = loadBundledAsset(assetPath);
        const mime = detectImageMime(assetPath, bytes);
        seedPhoto.run(assetPath, bytes, mime);
        imported++;
      }
      if (added || (!amendCatalogue && !place.galleryPhotos?.length)) continue;
      const stored = JSON.parse(readPlace.get(place.id).data);
      const previous = amendCatalogue ? applyCatalogueCorrections(stored, place) : stored;
      const newPaths = place.galleryPhotos?.length ? place.galleryImages.filter(path => !previous.galleryImages?.includes(path)) : [];
      const newPhotos = place.galleryPhotos?.filter(photo => !previous.galleryPhotos?.some(saved => saved.src === photo.src)) ?? [];
      if (newPaths.length || newPhotos.length) {
        previous.galleryImages = [...(previous.galleryImages ?? []), ...newPaths];
        previous.galleryPhotos = [...(previous.galleryPhotos ?? []), ...newPhotos];
      }
      if (previous !== stored || newPaths.length || newPhotos.length) {
        updatePlace.run(JSON.stringify(previous), place.id);
        imported++;
      }
    }
    if (amendCatalogue) db.prepare('INSERT INTO data_migrations VALUES (?)').run(catalogueMigration);
    if (imported) db.exec('UPDATE revisions SET value=value+1 WHERE id=1; UPDATE catalogue_revision SET value=value+1 WHERE id=1');
    db.exec('COMMIT');
  } catch (failure) {
    db.exec('ROLLBACK');
    db.close();
    throw failure;
  }

  const find = db.prepare('SELECT * FROM records WHERE kind = ? AND id = ?');
  const put = db.prepare(`INSERT INTO records (kind,id,owner,parent,data) VALUES (?,?,?,?,?)
    ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data,parent=excluded.parent`);
  const remove = db.prepare('DELETE FROM records WHERE kind=? AND id=?');
  const ownerData = db.prepare('SELECT data FROM private WHERE owner=? AND kind=? AND id=?');
  const countTrips = db.prepare("SELECT count(*) AS n FROM private WHERE owner=? AND kind='trip'");
  const putPrivate = db.prepare(`INSERT INTO private VALUES (?,?,?,?) ON CONFLICT(owner,kind,id) DO UPDATE SET data=excluded.data`);
  const removePrivate = db.prepare('DELETE FROM private WHERE owner=? AND kind=? AND id=?');
  const list = db.prepare('SELECT * FROM records WHERE kind=? ORDER BY rowid DESC LIMIT 5000');
  const clearSelections = db.prepare('DELETE FROM private WHERE kind=? AND id=?');
  const readRevision = db.prepare('SELECT value FROM revisions WHERE id=1');
  const getFile = db.prepare('SELECT * FROM media WHERE id=?');
  const refFile = db.prepare('INSERT OR IGNORE INTO media_refs VALUES (?,?,?)');
  const clearRefs = db.prepare('DELETE FROM media_refs WHERE kind=? AND record_id=?');
  const authorById = db.prepare('SELECT profile FROM authors WHERE id=?');
  const upsertAuthor = db.prepare('INSERT INTO authors VALUES (?,?) ON CONFLICT(id) DO UPDATE SET profile=excluded.profile');
  const social = createSocialFeatures(db, { InputError });
  const operations = createCommunityOperations(db, { ensure, str, idOf, uuidPattern, find, decode, social });
  const auth = createAuth(db, { InputError, ensure, str, principal, social, upsertAuthor, isClosed: operations.isClosed });
  const addMediaRow = db.prepare('INSERT INTO media VALUES (?,?,?,?,?)');
  const reviewByAuthor = db.prepare("SELECT * FROM records WHERE kind='reviews' AND parent=? AND owner=? AND NOT coalesce(json_extract(data,'$.withdrawn'),0) ORDER BY rowid DESC LIMIT 1");
  const countComments = db.prepare("SELECT count(*) AS n FROM records WHERE kind='comments' AND parent=? AND NOT coalesce(json_extract(data,'$.deleted'),0)");

  function isVisible(row, account) {
    return Boolean(row && !(row.kind === 'posts' && decode(row).scheduledAt) && !social.hidden(row.kind, row.id) && !social.related(row.owner, account?.profile.id));
  }

  function storyFields(body, previous) {
    const replyPolicy = enumValue(body.replyPolicy ?? previous?.replyPolicy ?? 'everyone', ['everyone', 'followers', 'closed']);
    const captions = body.reelCaptions ?? previous?.reelCaptions;
    if (captions != null) {
      ensure((body.format ?? previous?.format) === 'reel', 'Only reels can include captions.');
      ensure(typeof captions === 'string' && captions.length <= 12_000 && /^WEBVTT(?:\r?\n|$)/.test(captions), 'Choose a valid WebVTT caption file.');
    }
    return { replyPolicy, reelCaptions: captions || undefined };
  }

  function publishDue() {
    const now = new Date().toISOString();
    const due = db.prepare(`SELECT rowid FROM records WHERE kind='posts' AND json_extract(data,'$.scheduledAt') <= ?
      ORDER BY json_extract(data,'$.scheduledAt'),rowid LIMIT 100`).all(now);
    if (!due.length) return;
    const release = db.prepare(`UPDATE records SET rowid=(SELECT coalesce(max(rowid),0)+1 FROM records),
      data=json_set(json_remove(data,'$.scheduledAt'),'$.createdAt',?) WHERE rowid=?`);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const item of due) release.run(now, item.rowid);
      db.exec('UPDATE revisions SET value=value+1; COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function decode(row) { return row ? JSON.parse(row.data) : undefined; }
  function destination(id) {
    idOf(id);
    const place = decode(find.get('places', id)) ?? starterPlaces.get(id);
    ensure(place, 'Destination not found.', 404);
    return place;
  }

  const journeys = createJourneyFeatures(db, {
    ensure, str, number, idOf, uuidPattern, destination, find, decode, ownerData, putPrivate, removePrivate,
  });

  function owns(row, account) {
    ensure(row?.owner === account.profile.id, 'Only the owner can change this item.', 403);
  }

  function canManage(placeId, account) {
    const record = find.get('places', placeId);
    return account.profile.activeRole === 'admin' ||
      (record?.owner ? record.owner === account.profile.id : account.assigned.includes(placeId));
  }
  function canEditGuide(placeId, account) {
    const owner = find.get('places', placeId)?.owner;
    return canManage(placeId, account) || Boolean(owner && db.prepare('SELECT 1 FROM guide_editors WHERE place=? AND editor=? AND manager=?')
      .get(placeId, account.profile.id, owner));
  }

  function archiveGuide(place) {
    if (!place) return;
    const file = place.coverImage?.startsWith(mediaPrefix) ? place.coverImage.slice(mediaPrefix.length) : null;
    db.prepare('INSERT INTO guide_history VALUES (?,?,?,?,?)').run(randomUUID(), place.id, new Date().toISOString(), JSON.stringify(place), file);
    db.prepare('DELETE FROM guide_history WHERE place=? AND id NOT IN (SELECT id FROM guide_history WHERE place=? ORDER BY rowid DESC LIMIT 30)')
      .run(place.id, place.id);
  }

  function guideTools(id, account) {
    const place = destination(id);
    const owner = find.get('places', id)?.owner;
    const manage = !!(account && canManage(id, account));
    const history = db.prepare('SELECT id, edited, data FROM guide_history WHERE place=? ORDER BY rowid DESC').all(id)
      .map(row => {
        const guide = JSON.parse(row.data);
        return { id: row.id, edited: row.edited, name: guide.name, overview: guide.overview,
          ...((account && canEditGuide(id, account)) && { title: place.name }) };
      });
    const editors = manage && owner ? db.prepare('SELECT editor FROM guide_editors WHERE place=? AND manager=?').all(id, owner)
      .map(row => ({ id: row.editor, name: JSON.parse(authorById.get(row.editor)?.profile ?? '{}').fullName ?? 'Traveler' })) : [];
    return { history, editors };
  }

  function mediaUrl(value, owner, allowedPrevious = []) {
    const url = str(value, 2048);
    if (!url || stockMedia.has(url) || allowedPrevious.includes(url)) return url;
    if (url.startsWith(mediaPrefix)) {
      const file = getFile.get(idOf(url.slice(mediaPrefix.length), uuidPattern));
      ensure(file?.owner === owner, 'Upload media from your own account.', 403);
      return url;
    }
    return httpsUrl(url);
  }

  function write(kind, id, owner, parent, document, urls = []) {
    put.run(kind, id, owner, parent, JSON.stringify(document));
    clearRefs.run(kind, id);
    for (const url of urls) {
      if (url?.startsWith(mediaPrefix)) refFile.run(kind, id, url.slice(mediaPrefix.length));
    }
  }

  function publicMutation(kind, id, body, account, method) {
    idOf(id);
    const owner = account.profile.id;
    const record = find.get(kind, id);
    const previous = decode(record);
    const createdAt = previous?.createdAt ?? new Date().toISOString();
    if (method === 'DELETE') {
      ensure(['posts', 'updates', 'listings', 'comments', 'reviews'].includes(kind), 'This item cannot be deleted here.', 405);
      ensure(record, 'Item not found.', 404);
      if (kind === 'updates') ensure(canManage(previous.destinationId, account), 'Only the destination manager can remove this update.', 403);
      else owns(record, account);
      if (kind === 'comments') {
        clearSelections.run('commentLikes', id);
        write(kind, id, owner, record.parent, { ...previous, text: '', deleted: true });
        return;
      }
      if (kind === 'posts') {
        db.prepare("DELETE FROM private WHERE kind='commentLikes' AND id IN (SELECT id FROM records WHERE kind='comments' AND parent=?)").run(id);
        db.prepare("DELETE FROM records WHERE kind='comments' AND parent=?").run(id);
        for (const selection of ['likes', 'saves', 'hiddenPosts']) clearSelections.run(selection, id);
      }
      if (kind === 'reviews') {
        const retired = db.prepare("SELECT * FROM records WHERE kind='reviews' AND parent=? AND owner=? AND id!=?").all(record.parent, owner, id);
        for (const old of retired) {
          clearSelections.run('helpful', old.id);
          write(kind, old.id, owner, old.parent, { ...decode(old), withdrawn: true });
        }
        clearSelections.run('helpful', id);
      }
      remove.run(kind, id);
      return;
    }

    if (kind === 'places') {
      const base = previous ?? starterPlaces.get(id);
      if (base) ensure(canEditGuide(id, account), 'Only the destination manager or an assigned editor can edit this place.', 403);
      else idOf(id, uuidPattern);
      const name = str(body.name, 90, true);
      const state = str(body.state, 65, true);
      const latitude = number(body.latitude, -90, 90);
      const longitude = number(body.longitude, -180, 180);
      const allPlaces = new Map(starterPlaces);
      for (const row of db.prepare("SELECT * FROM records WHERE kind='places'").all()) allPlaces.set(row.id, decode(row));
      ensure(![...allPlaces.values()].some(place => place.id !== id &&
        place.name.toLowerCase() === name.toLowerCase() && place.state.toLowerCase() === state.toLowerCase()),
      'This destination is already listed.', 409);
      const coverImage = mediaUrl(body.coverImage, owner, [base?.coverImage]);
      if (coverImage.startsWith(mediaPrefix)) ensure(getFile.get(coverImage.slice(mediaPrefix.length))?.mime.startsWith('image/'), 'A cover must be an image.');
      const category = body.category === undefined ? base?.category : body.category === null ? undefined :
        enumValue(body.category, ['Heritage', 'Nature', 'Wildlife', 'Beach', 'Mountains', 'Culture', 'City']);
      const bestMonths = body.bestMonths ?? base?.bestMonths ?? [];
      ensure(Array.isArray(bestMonths) && bestMonths.length <= 12 && bestMonths.every(month => Number.isInteger(month) && month >= 1 && month <= 12), 'Choose valid months.');
      const facts = body.facts === undefined ? base?.facts : guideFacts(body.facts);
      ensure(!bestMonths.length || facts, 'Add a source and date to verify recommended months.');
      const stops = body.walkingStops ?? base?.walkingStops ?? [];
      ensure(Array.isArray(stops) && stops.length <= 20, 'Add up to 20 walking stops.');
      const walkingStops = stops.map(stop => {
        ensure(stop && typeof stop === 'object', 'Enter valid walking stops.');
        const lat = number(stop.latitude, -90, 90, null);
        const lng = number(stop.longitude, -180, 180, null);
        ensure((lat === null) === (lng === null), 'Enter both walking stop coordinates or leave them blank.');
        return { name: str(stop.name, 100, true), latitude: lat ?? undefined, longitude: lng ?? undefined };
      });
      const place = {
        seasonalWeather: { summer: '', winter: '' }, emergencyContacts: { police: '', medical: '' },
        connectivityInfo: { jio: '', airtel: '', bsnl: '' }, topSpotsCount: 0, guideCount: 0, galleryImages: [],
        ...base, id, name, state, latitude, longitude, coverImage,
        photoCredit: coverImage === base?.coverImage ? base?.photoCredit : undefined,
        slug: base?.slug ?? `place-${id}`, region: str(body.region, 65) || state,
        tagline: str(body.tagline, 120), overview: str(body.overview, 2500, true),
        bestTimeToVisit: str(body.bestTimeToVisit, 180), openingHours: str(body.openingHours, 180),
        estimatedDailyBudgetInr: number(body.estimatedDailyBudgetInr, 0, 1_000_000, 0),
        category, bestMonths: [...new Set(bestMonths)], facts, walkingStops,
      };
      if (base && !canManage(id, account)) {
        for (const key of ['name', 'state', 'region', 'coverImage', 'latitude', 'longitude']) {
          ensure(place[key] === base[key], 'Only the manager can change the name, region, cover photo or map pin.', 403);
        }
      }
      if (base && JSON.stringify(place) !== JSON.stringify(base)) archiveGuide(base);
      write(kind, id, record?.owner ?? (base && account.profile.activeRole === 'admin' ? '' : owner), '', place, [coverImage]);
      return;
    }

    idOf(id, uuidPattern);
    if (record && kind !== 'updates') owns(record, account);
    if (kind === 'posts') {
      if (record) {
        if (body.format) return;
        const caption = str(body.caption ?? previous.caption, previous.format === 'quick_tip' ? 500 : 2200, true);
        const destinationChanged = Object.hasOwn(body, 'destinationId');
        const place = body.destinationId ? destination(body.destinationId) : undefined;
        const location = destinationChanged ? {
          destinationId: place?.id, latitude: place?.latitude, longitude: place?.longitude,
          state: place?.state ?? '', region: place?.region ?? '',
        } : {};
        const sticker = body.sticker === undefined ? previous.sticker : body.sticker ? enumValue(body.sticker, stickers) : undefined;
        const thumbnailUrl = previous.format === 'reel' && destinationChanged ? previous.reelCover ?? place?.coverImage ?? '' : previous.thumbnailUrl;
        write(kind, id, owner, destinationChanged ? place?.id ?? '' : record.parent, {
          ...previous, ...location, sticker, caption, thumbnailUrl,
          ...storyFields(body, previous),
          mentions: social.mentionReferences(caption, previous.mentions),
          photoDescriptions: social.photoDescriptions(body.photoDescriptions, previous.carouselImages?.length ?? 0, previous.photoDescriptions),
          spotName: Object.hasOwn(body, 'spotName') ? str(body.spotName, 100) || place?.name || 'Across India' : destinationChanged ? place?.name ?? 'Across India' : previous.spotName,
          howToReach: Object.hasOwn(body, 'howToReach') ? str(body.howToReach, 500) : previous.howToReach,
          costInInr: Object.hasOwn(body, 'costInInr') ? number(body.costInInr, 0, 1_000_000, null) ?? undefined : previous.costInInr,
        }, [thumbnailUrl, previous.videoUrl, ...(previous.carouselImages ?? [])]);
        return;
      }
      const place = body.destinationId ? destination(body.destinationId) : undefined;
      const format = enumValue(body.format, ['quick_tip', 'carousel_note', 'reel']);
      const images = body.carouselImages ?? [];
      ensure(Array.isArray(images) && images.length <= 6, 'Choose up to six images.');
      const carouselImages = format === 'carousel_note' ? images.map(value => mediaUrl(value, owner)) : [];
      ensure(format !== 'carousel_note' || carouselImages.length > 0, 'Add a photo.');
      ensure(carouselImages.every(url => url.startsWith(mediaPrefix) && getFile.get(url.slice(mediaPrefix.length))?.mime.startsWith('image/')), 'Upload supported photos.');
      const videoUrl = format === 'reel' ? mediaUrl(body.videoUrl, owner) : '';
      ensure(format !== 'reel' || (videoUrl.startsWith(mediaPrefix) && getFile.get(videoUrl.slice(mediaPrefix.length))?.mime.startsWith('video/')), 'Upload a supported video.');
      const reelCover = format === 'reel' && body.reelCover ? mediaUrl(body.reelCover, owner) : '';
      if (reelCover) ensure(reelCover.startsWith(mediaPrefix) && getFile.get(reelCover.slice(mediaPrefix.length))?.mime.startsWith('image/'), 'Upload a photo for the reel cover.');
      const thumbnailUrl = carouselImages[0] || reelCover || (format === 'reel' ? (place?.coverImage ?? '') : '');
      const caption = str(body.caption, format === 'quick_tip' ? 500 : 2200, true);
      let scheduledAt;
      if (body.scheduledAt) {
        const time = Date.parse(str(body.scheduledAt, 40, true));
        ensure(Number.isFinite(time) && time > Date.now() && time <= Date.now() + 90 * 86_400_000, 'Choose a publication time in the next 90 days.');
        scheduledAt = new Date(time).toISOString();
      }
      const post = {
        id, destinationId: place?.id, format, createdAt, caption, mentions: social.mentionReferences(caption),
        ...storyFields(body), scheduledAt, reelCover: reelCover || undefined,
        photoDescriptions: social.photoDescriptions(body.photoDescriptions, carouselImages.length),
        sticker: body.sticker ? enumValue(body.sticker, stickers) : undefined,
        spotName: str(body.spotName, 100) || place?.name || 'Across India', state: place?.state ?? '', region: place?.region ?? '',
        latitude: place?.latitude, longitude: place?.longitude, costInInr: number(body.costInInr, 0, 1_000_000, null) ?? undefined,
        howToReach: str(body.howToReach, 500), videoUrl: videoUrl || undefined, thumbnailUrl, carouselImages,
        likesCount: 0, savesCount: 0, sharesCount: 0, viewsCount: 0, commentsCount: 0,
      };
      write(kind, id, owner, place?.id ?? '', post, [thumbnailUrl, videoUrl, ...carouselImages].filter(Boolean));
      return;
    }

    if (kind === 'comments') {
      const text = str(body.text, 1000, true);
      if (previous) {
        ensure(!previous.deleted, 'This comment was deleted.', 404);
        ensure(isVisible(find.get('posts', record.parent), account), 'The original story could not be found.', 404);
        write(kind, id, owner, record.parent, { ...previous, text, mentions: social.mentionReferences(text, previous.mentions), editedAt: new Date().toISOString() });
        return;
      }
      const postId = idOf(body.postId, uuidPattern);
      const storyRow = find.get('posts', postId);
      ensure(isVisible(storyRow, account), 'The original story could not be found.', 404);
      const policy = decode(storyRow).replyPolicy ?? 'everyone';
      ensure(storyRow.owner === owner || policy === 'everyone' || policy === 'followers' && ownerData.get(owner, 'following', storyRow.owner),
        'The author has limited replies to this story.', 403);
      const replyTo = body.replyTo ? idOf(body.replyTo, uuidPattern) : undefined;
      if (replyTo) {
        const parent = find.get('comments', replyTo);
        const root = decode(parent);
        ensure(isVisible(parent, account) && root?.postId === postId && !root.replyTo && !root.deleted, 'Reply to an active comment on this story.');
      }
      write(kind, id, owner, postId, { id, postId, text, createdAt, replyTo, mentions: social.mentionReferences(text) });
      return;
    }
    if (kind === 'replies') {
      const parent = idOf(body[ kind === 'comments' ? 'postId' : 'threadId'], uuidPattern);
      ensure(isVisible(find.get('questions', parent), account), 'The original post could not be found.', 404);
      write(kind, id, owner, parent, { id, threadId: parent, replyText: str(body.replyText, 1000, true), createdAt });
      return;
    }

    const place = destination(body.destinationId);
    const common = { id, destinationId: place.id, createdAt, title: str(body.title, 200, true) };
    if (kind === 'updates') {
      ensure(canManage(place.id, account), 'Only the destination manager can publish updates.', 403);
      ensure(!previous || previous.destinationId === place.id, 'An update cannot move to another destination.');
      const startsOn = body.startsOn === undefined ? previous?.startsOn : discoveryDate(body.startsOn) || undefined;
      const endsOn = body.endsOn === undefined ? previous?.endsOn : discoveryDate(body.endsOn) || undefined;
      ensure(!startsOn || !endsOn || startsOn <= endsOn, 'The end of an advisory cannot be before its start.');
      write(kind, id, record?.owner ?? owner, place.id, {
        ...common, category: enumValue(body.category, ['Weather', 'Opening hours', 'Travel advisory', 'Local news']),
        detail: str(body.detail, 2000, true),
        sourceUrl: body.sourceUrl === undefined ? previous?.sourceUrl : httpsUrl(body.sourceUrl) || undefined,
        startsOn, endsOn, editedAt: previous ? new Date().toISOString() : undefined,
      });
    } else if (kind === 'listings') {
      const category = enumValue(body.category, ['Tour package', 'Hotel or stay', 'Travel agency', 'Food and drink', 'Local service']);
      ensure(account.profile.activeRole === (category === 'Tour package' ? 'local_guide' : 'business'), 'This account type cannot publish this listing.', 403);
      write(kind, id, owner, place.id, { ...common, category, ...social.listingFields(body, previous), confirmedAt: new Date().toISOString(), detail: str(body.detail, 2800, true), duration: str(body.duration, 60),
        priceInr: number(body.priceInr, 0, 1_000_000_000, null) ?? undefined, contactUrl: httpsUrl(body.contactUrl) });
    } else if (kind === 'reviews') {
      const rating = number(body.rating, 1, 5);
      ensure(Number.isInteger(rating), 'Choose one to five stars.');
      ensure(!previous || previous.destinationId === place.id, 'Choose the original destination.');
      const prior = reviewByAuthor.get(place.id, owner);
      const reviewId = record?.id ?? prior?.id ?? id;
      const photos = body.photos ?? decode(prior)?.photos ?? [];
      ensure(Array.isArray(photos) && photos.length <= 6, 'Choose up to six images.');
      const urls = photos.map(value => mediaUrl(value, owner, decode(prior)?.photos));
      ensure(urls.every(url => url.startsWith(mediaPrefix) && getFile.get(url.slice(mediaPrefix.length))?.mime.startsWith('image/')), 'Upload supported photos.');
      write(kind, reviewId, owner, place.id, { ...common, id: reviewId, createdAt: decode(prior)?.createdAt ?? createdAt,
        editedAt: prior ? new Date().toISOString() : undefined, destinationName: place.name, rating, photos: urls,
        reviewText: str(body.reviewText, 1500, true), travelTips: str(body.travelTips, 500), visitMonth: str(body.visitMonth, 40),
        travelType: body.travelType ? enumValue(body.travelType, ['Solo', 'Family', 'Couple', 'Friends']) : undefined }, urls);
    } else if (kind === 'questions') {
      write(kind, id, owner, place.id, { ...common, destinationName: place.name, latitude: place.latitude, longitude: place.longitude,
        status: 'active', category: enumValue(body.category, ['Road Conditions', 'Safety', 'Food & Stays', 'Permits & Weather', 'Local Culture']) });
    }
  }

  function privateMutation(kind, id, body, account, method) {
    const owner = account.profile.id;
    if (kind === 'profile') return;
    if (kind === 'collections') return journeys.mutateCollection(id, body, account, method);
    if (kind === 'trip') {
      if (id !== 'current') idOf(id, uuidPattern);
      ensure(method === 'PUT', 'Invalid journey action.');
      const saved = decode(ownerData.get(owner, kind, id));
      ensure(body.version === (saved?.version ?? 0), 'Your journey changed elsewhere. Reopen it and try again.', 409);
      if (body.remove === true) {
        ensure(saved, 'Journey not found.', 404);
        journeys.revokeShare(account, saved.trip.id);
        removePrivate.run(owner, kind, id);
        return;
      }
      ensure(saved || countTrips.get(owner).n < 20, 'You can keep up to 20 journeys.');
      const trip = body.trip;
      ensure(trip && Array.isArray(trip.stops) && trip.stops.length <= 250, 'A journey can contain up to 250 stops.');
      const tripId = idOf(trip.id, uuidPattern);
      ensure((id === 'current' || tripId === id) && (!saved || tripId === saved.trip.id), 'Journey ID does not match.');
      const previousStops = new Map(saved?.trip.stops.map(stop => [stop.id, stop]));
      const stops = trip.stops.map(stop => ({
        id: idOf(stop.id, uuidPattern), tripId, postId: stop.postId ? idOf(stop.postId, uuidPattern) : undefined,
        spotName: str(stop.spotName, 100, true), state: str(stop.state, 65),
        notes: str(stop.notes, 1000), ...journeys.stopLocation(stop, previousStops.get(stop.id)),
        dayNumber: Math.trunc(number(stop.dayNumber, 1, 99)), orderInDay: Math.trunc(number(stop.orderInDay, 1, 250)),
        stayMinutes: Math.trunc(number(stop.stayMinutes, 0, 1440)), costInInr: number(stop.costInInr, 0, 1_000_000, 0),
        thumbnailUrl: stockMedia.has(stop.thumbnailUrl) || /^\/media\/uploads\/[a-f\d-]{36}$/i.test(stop.thumbnailUrl ?? '') ? stop.thumbnailUrl : '',
      }));
      ensure(new Set(stops.map(stop => stop.id)).size === stops.length, 'Each stop must have a unique ID.');
      journeys.ensureDistinctStops(stops, saved?.trip.stops);
      putPrivate.run(owner,kind,id,JSON.stringify({ version: body.version + 1, trip: {
        id: tripId, title: str(trip.title, 100, true), description: str(trip.description, 1000), stops,
        ...journeys.tripDetails(trip, saved?.trip),
        totalBudgetInr: stops.reduce((total, stop) => total + stop.costInInr, 0),
        isPublic: false, shareSlug: idOf(trip.shareSlug, uuidPattern), createdAt: saved?.trip.createdAt ?? new Date().toISOString(),
      } }));
      return;
    }
    idOf(id);
    if (kind === 'passport') ensure(account.profile.activeRole === 'traveler', 'Passport stamps are for travelers.', 403);
    if (method === 'DELETE') { removePrivate.run(owner, kind, id); return; }
    let value = true;
    if (kind === 'passport') {
      const place = destination(id);
      value = { destinationId: id, name: place.name, state: place.state, ...journeys.passportDates(body, decode(ownerData.get(owner, kind, id))),
        stampedAt: decode(ownerData.get(owner, kind, id))?.stampedAt ?? new Date().toISOString() };
    } else if (kind === 'savedPlaces' || kind === 'followedPlaces') destination(id);
    else if (kind === 'following') {
      idOf(id, uuidPattern);
      ensure(!social.related(owner, id), 'This account is unavailable.', 404);
    }
    else if (kind === 'mutedAuthors') {
      ensure(id !== owner && authorById.get(idOf(id, uuidPattern)), 'Author not found.', 404);
    } else if (kind === 'commentLikes') {
      const row = find.get('comments', id);
      ensure(isVisible(row, account) && !decode(row).deleted && isVisible(find.get('posts', row.parent), account), 'Comment not found.', 404);
    }
    else {
      const target = { likes: 'posts', saves: 'posts', hiddenPosts: 'posts', questionVotes: 'questions', replyVotes: 'replies', helpful: 'reviews' }[kind];
      const row = find.get(target, id);
      ensure(isVisible(row, account) && (target !== 'replies' || isVisible(find.get('questions', row.parent), account)), 'Item not found.', 404);
    }
    putPrivate.run(owner, kind, id, JSON.stringify(value));
  }

  const publicKinds = new Set(['posts', 'places', 'updates', 'listings', 'comments', 'questions', 'replies', 'reviews']);
  const privateKinds = new Set(['trip', 'profile', 'passport', 'collections', 'following', 'followedPlaces', 'savedPlaces', 'likes', 'saves', 'questionVotes', 'replyVotes', 'helpful', 'commentLikes', 'hiddenPosts', 'mutedAuthors']);

  function mutate(scope, kind, id, body, account, method) {
    ensure(body && typeof body === 'object' && !Array.isArray(body), 'Invalid request body.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const profile = { ...account.profile };
      if (profile.avatarUrl.startsWith(mediaPrefix)) {
        const file = getFile.get(profile.avatarUrl.slice(mediaPrefix.length));
        if (!file || file.owner !== profile.id) profile.avatarUrl = '';
      }
      upsertAuthor.run(profile.id, JSON.stringify(social.author(profile, { reserve: true })));
      if (scope === 'public' && kind === 'guideTools') {
        const current = destination(id);
        ensure(method === 'PUT' && canManage(id, account), 'Only the destination manager can use this tool.', 403);
        if (body.version) {
          const row = db.prepare('SELECT data FROM guide_history WHERE place=? AND id=?').get(id, idOf(body.version, uuidPattern));
          ensure(row, 'Guide version not found.', 404);
          const restored = JSON.parse(row.data);
          archiveGuide(current);
          write('places', id, find.get('places', id)?.owner ?? '', '', restored, [restored.coverImage]);
        } else {
          const owner = find.get('places', id)?.owner;
          const editor = idOf(body.editorId, uuidPattern);
          ensure(owner === account.profile.id && editor !== owner && authorById.get(editor), 'Choose another registered traveler. Only the page owner can assign editors.', 403);
          if (body.revoke === true) db.prepare('DELETE FROM guide_editors WHERE place=? AND editor=?').run(id, editor);
          else db.prepare('INSERT OR REPLACE INTO guide_editors VALUES (?,?,?)').run(id, editor, owner);
        }
      } else if (!operations.mutate(scope, kind, id, body, account, method) && !social.mutate(scope, kind, id, body, account, method)) {
        ensure((scope === 'public' ? publicKinds : privateKinds).has(kind), 'Unknown resource.', 404);
        if (scope === 'public') publicMutation(kind, id, body, account, method);
        else privateMutation(kind, id, body, account, method);
      }
      db.exec('UPDATE revisions SET value=value+1 WHERE id=1');
      if (scope === 'public' && ['places', 'managerDecisions', 'managerTransfers', 'guideTools'].includes(kind)) {
        db.exec('UPDATE catalogue_revision SET value=value+1 WHERE id=1');
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const totals = db.prepare('SELECT kind,id,count(*) AS n FROM private WHERE kind IN (\'likes\',\'saves\',\'commentLikes\',\'helpful\',\'questionVotes\',\'replyVotes\') GROUP BY kind,id');
  function viewer(account) {
    const owner = account?.profile.id;
    const authors = new Map();
    const counts = new Map(totals.all().map(row => [`${row.kind}:${row.id}`, row.n]));
    const count = (kind, id) => counts.get(`${kind}:${id}`) ?? 0;
    const selected = (kind, id) => Boolean(owner && ownerData.get(owner, kind, id));
    function withAuthor(row) {
      if (!authors.has(row.owner)) {
        const profile = row.owner === owner ? account.profile : JSON.parse(authorById.get(row.owner)?.profile ?? 'null');
        authors.set(row.owner, profile && social.author(profile));
      }
      return { ...decode(row), author: authors.get(row.owner) };
    }
    const post = row => ({ ...withAuthor(row), likesCount: count('likes', row.id), savesCount: count('saves', row.id),
      commentsCount: countComments.get(row.id).n });
    const comment = row => ({ ...withAuthor(row), likesCount: count('commentLikes', row.id), isLiked: selected('commentLikes', row.id) });
    const read = (kind, filter = row => isVisible(row, account)) => list.all(kind).filter(filter);
    return { withAuthor, count, selected, post, comment, read };
  }

  const pageRows = db.prepare("SELECT rowid AS cursor,* FROM records WHERE kind='posts' AND rowid<? ORDER BY rowid DESC LIMIT 96");
  const commentRows = db.prepare("SELECT rowid AS cursor,* FROM records WHERE kind='comments' AND parent=? AND rowid<? ORDER BY rowid DESC LIMIT 96");
  function readPage(account, before, postId, views = viewer(account)) {
    const perPage = postId ? 40 : 30;
    if (postId) ensure(isVisible(find.get('posts', postId), account), 'Story not found.', 404);
    const cursor = before == null || before === '' ? Number.MAX_SAFE_INTEGER : Number(before);
    ensure(Number.isSafeInteger(cursor) && cursor > 0, 'Invalid page cursor.');
    let boundary = cursor;
    const picked = [];
    while (picked.length <= perPage) {
      const rows = postId ? commentRows.all(postId, boundary) : pageRows.all(boundary);
      for (const row of rows) {
        if (isVisible(row, account)) picked.push(row);
        if (picked.length > perPage) break;
      }
      if (rows.length < 96) break;
      boundary = rows.at(-1).cursor;
    }
    const page = picked.slice(0, perPage);
    return { items: page.map(postId ? views.comment : views.post), next: picked.length > perPage ? page.at(-1).cursor : null };
  }

  function catalogue() {
    return list.all('places').map(row => ({ place: decode(row), ownerId: row.owner || undefined }));
  }

  function snapshot(account, compact = false) {
    const owner = account?.profile.id;
    const personal = { passport: [], collections: [], following: [], followedPlaces: [], savedPlaces: [], likes: [], saves: [], questionVotes: [], replyVotes: [], helpful: [],
      commentLikes: [], hiddenPosts: [], mutedAuthors: [],
      trip: null, tripVersion: 0, trips: [] };
    if (owner) {
      for (const item of db.prepare('SELECT * FROM private WHERE owner=? ORDER BY rowid DESC').all(owner)) {
        if (item.kind === 'trip') {
          const saved = decode(item);
          personal.trips.push({ ...saved, recordId: item.id });
          if (item.id === 'current') { personal.trip = saved.trip; personal.tripVersion = saved.version; }
        }
        else if (item.kind === 'passport') personal.passport.push(decode(item));
        else if (item.kind === 'collections') personal.collections.push(decode(item));
        else if (Array.isArray(personal[item.kind])) personal[item.kind].push(item.id);
      }
    }
    const views = viewer(account);
    const { withAuthor, count, post, comment, read } = views;
    const feed = compact ? readPage(account, null, undefined, views) : { items: read('posts').map(post), next: null };
    const feedIds = feed.items.map(item => item.id);
    const seen = new Set(feedIds);
    const ownOrSaved = compact && owner ? [
      ...db.prepare("SELECT * FROM records WHERE kind='posts' AND owner=? ORDER BY rowid DESC LIMIT 5000").all(owner),
      ...personal.saves.map(id => find.get('posts', id)),
    ].filter(row => {
      if (!isVisible(row, account) || seen.has(row.id)) return false;
      seen.add(row.id);
      return true;
    }).map(post) : [];
    const repliesByQuestion = new Map();
    for (const row of read('replies').reverse()) {
      const replies = repliesByQuestion.get(row.parent) ?? [];
      const item = withAuthor(row);
      replies.push({ ...item, isVerifiedLocalReply: Boolean(item.author?.isVerifiedGuide),
        upvotesCount: count('replyVotes',row.id), isUpvoted: personal.replyVotes.includes(row.id) });
      repliesByQuestion.set(row.parent, replies);
    }
    return {
      revision: readRevision.get().value,
      catalogueRevision: readCatalogueRevision.get().value,
      places: compact ? undefined : catalogue(),
      ...(compact && { feedIds, feedNext: feed.next }),
      posts: [...feed.items, ...ownOrSaved],
      updates: read('updates').map(withAuthor),
      listings: read('listings').filter(row => row.owner === owner || !['draft', 'paused'].includes(decode(row).status)).map(withAuthor),
      profiles: db.prepare("SELECT profile FROM authors WHERE json_extract(profile,'$.activeRole')!='admin' AND NOT EXISTS (SELECT 1 FROM closed_accounts WHERE id=authors.id) AND (EXISTS (SELECT 1 FROM records WHERE owner=authors.id AND kind!='places' AND coalesce(json_extract(data,'$.deleted'),0)=0) OR EXISTS (SELECT 1 FROM account_handles WHERE owner=authors.id)) ORDER BY rowid DESC LIMIT 1000").all()
        .map(row => JSON.parse(row.profile)).filter(profile => !social.related(profile.id, owner)).map(profile => social.author(profile)),
      comments: compact ? [] : read('comments').filter(row => isVisible(find.get('posts', row.parent), account)).map(comment),
      reviews: read('reviews').filter(row => reviewByAuthor.get(row.parent, row.owner)?.id === row.id).map(row => ({ ...withAuthor(row), helpfulCount: count('helpful',row.id), isHelpful: personal.helpful.includes(row.id) })),
      questions: read('questions').map(row => {
        const replies = repliesByQuestion.get(row.id) ?? [];
        const accepted = social.acceptedAnswer(row.id);
        const acceptedReplyId = replies.some(reply => reply.id === accepted) ? accepted : undefined;
        return { ...withAuthor(row), status: acceptedReplyId ? 'resolved' : 'active', acceptedReplyId,
          upvotesCount: count('questionVotes',row.id), isUpvoted: personal.questionVotes.includes(row.id), repliesCount: replies.length, replies };
      }),
      account: personal,
      scheduledPosts: owner ? db.prepare("SELECT * FROM records WHERE kind='posts' AND owner=? AND json_extract(data,'$.scheduledAt') IS NOT NULL ORDER BY json_extract(data,'$.scheduledAt')").all(owner)
        .filter(row => !social.hidden('posts', row.id)).map(post) : [],
      guidePermissions: owner ? db.prepare("SELECT g.place AS id FROM guide_editors g JOIN records r ON r.kind='places' AND r.id=g.place AND r.owner=g.manager WHERE g.editor=?")
        .all(owner).map(row => row.id) : [],
      ...social.snapshotFields(account),
    };
  }

  const readCatalogueRevision = db.prepare('SELECT value FROM catalogue_revision WHERE id=1');
  return {
    mutate, snapshot, catalogue, journeys, readPage, guideTools, operations, auth, publishDue, close: () => db.close(),
    mediaStats: () => db.prepare('SELECT count(*) AS files, coalesce(sum(bytes),0) AS bytes, coalesce(sum(bytes) FILTER (WHERE created>=?),0) AS recentBytes FROM media')
      .get(Date.now() - 7 * 86_400_000),
    revision: () => readRevision.get().value,
    catalogueRevision: () => readCatalogueRevision.get().value,
    story: (id, account) => {
      const row = find.get('posts', idOf(id, uuidPattern));
      ensure(isVisible(row, account), 'Story not found.', 404);
      return viewer(account).post(row);
    },
    profile: (id, account) => {
      const row = authorById.get(idOf(id, uuidPattern));
      const profile = row && JSON.parse(row.profile);
      ensure(profile && !operations.isClosed(id) && (profile.activeRole !== 'admin' || id === account?.profile.id) && !social.related(id, account?.profile.id), 'Profile not found.', 404);
      return social.author(profile);
    },
    discovery: createDiscovery(db, { destination, canManage, InputError }),
    destinationPhoto: path => {
      const row = readPhoto.get(path);
      return row ? { bytes: row.webp, mime: row.mime || 'image/webp' } : undefined;
    },
    destinationCoverPhoto: id => {
      if (!idPattern.test(id)) return undefined;
      const place = decode(find.get('places', id)) ?? starterPlaces.get(id);
      if (!place?.coverImage) return undefined;
      const row = readPhoto.get(place.coverImage);
      return row ? { bytes: row.webp, mime: row.mime || 'image/webp' } : undefined;
    },
    hasMedia: id => Boolean(getFile.get(id)),
    addMedia: (id, owner, mime, bytes) => addMediaRow.run(id, owner, mime, bytes, Date.now()),
    addMediaBatch: (owner, staged) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const { id, mime, bytes } of staged) addMediaRow.run(id, owner, mime, bytes, Date.now());
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    media: id => db.prepare(`SELECT * FROM media WHERE id=? AND (
      EXISTS(SELECT 1 FROM media_refs r JOIN records p ON p.kind=r.kind AND p.id=r.record_id
        LEFT JOIN moderated_content m ON m.kind=r.kind AND m.target=r.record_id
        WHERE r.media_id=? AND coalesce(m.hidden,0)=0 AND (p.kind!='posts' OR json_extract(p.data,'$.scheduledAt') IS NULL))
      OR EXISTS(SELECT 1 FROM authors WHERE json_extract(profile,'$.avatarUrl')='/media/uploads/' || ?)
    )`).get(id, id, id),
    removeMedia: (id, owner) => db.prepare(`DELETE FROM media WHERE id=? AND owner=?
      AND NOT EXISTS(SELECT 1 FROM media_refs WHERE media_id=?)
      AND NOT EXISTS(SELECT 1 FROM authors WHERE json_extract(profile,'$.avatarUrl')='/media/uploads/' || ?)
      AND NOT EXISTS(SELECT 1 FROM guide_history WHERE cover_file=?)`).run(id, owner, id, id, id).changes > 0,
    pruneMedia: (before) => db.prepare(`DELETE FROM media WHERE created < ?
      AND NOT EXISTS(SELECT 1 FROM media_refs WHERE media_id=media.id)
      AND NOT EXISTS(SELECT 1 FROM guide_history WHERE cover_file=media.id)
      AND NOT EXISTS(SELECT 1 FROM authors WHERE json_extract(profile,'$.avatarUrl')='/media/uploads/' || media.id)
      RETURNING id`).all(before),
  };
}
