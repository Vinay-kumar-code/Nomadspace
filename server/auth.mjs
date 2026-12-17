import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';

const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const handlePattern = /^[a-z0-9_]{3,24}$/i;
const allowedRoles = new Set(['traveler', 'local_guide', 'business', 'destination_manager']);
const sessionLifetimeMs = 30 * 86_400_000;

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function hashPassword(password, ensure) {
  ensure(typeof password === 'string' && password.length >= 6 && password.length <= 200,
    'Password must be between 6 and 200 characters.');
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt' || !parts[1] || !parts[2]) return false;
  try {
    const expected = Buffer.from(parts[2], 'hex');
    const actual = scryptSync(password, parts[1], 64);
    return expected.length === actual.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function toUser(row) {
  return {
    id: row.id,
    email: row.email,
    email_confirmed_at: row.email_confirmed_at,
    user_metadata: JSON.parse(row.user_metadata || '{}'),
    app_metadata: JSON.parse(row.app_metadata || '{}'),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function createAuth(db, { InputError, ensure, str, principal, social, upsertAuthor, isClosed }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      email_confirmed_at TEXT NOT NULL,
      user_metadata TEXT NOT NULL DEFAULT '{}',
      app_metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions(user_id);
    CREATE INDEX IF NOT EXISTS auth_sessions_expires ON auth_sessions(expires_at);
  `);

  const getUserById = db.prepare('SELECT * FROM auth_users WHERE id=?');
  const getUserByEmail = db.prepare('SELECT * FROM auth_users WHERE email=?');
  const insertUser = db.prepare('INSERT INTO auth_users VALUES (?,?,?,?,?,?,?,?)');
  const updateUserRow = db.prepare('UPDATE auth_users SET user_metadata=?, updated_at=? WHERE id=?');
  const updatePasswordRow = db.prepare('UPDATE auth_users SET password_hash=?, updated_at=? WHERE id=?');
  const insertSession = db.prepare('INSERT INTO auth_sessions VALUES (?,?,?,?)');
  const getSessionUser = db.prepare(`
    SELECT u.* FROM auth_sessions s
    JOIN auth_users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `);
  const deleteSession = db.prepare('DELETE FROM auth_sessions WHERE token_hash=?');
  const deleteUserSessions = db.prepare('DELETE FROM auth_sessions WHERE user_id=?');
  const deleteOtherSessions = db.prepare('DELETE FROM auth_sessions WHERE user_id=? AND token_hash!=?');
  const pruneExpiredSessions = db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?');

  function issueSession(row) {
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + sessionLifetimeMs).toISOString();
    const token = randomBytes(32).toString('base64url');
    pruneExpiredSessions.run(nowIso);
    insertSession.run(sha256(token), row.id, nowIso, expiresAt);
    const user = toUser(row);
    return {
      user,
      session: {
        access_token: token,
        token_type: 'bearer',
        expires_at: expiresAt,
        user,
      },
    };
  }

  function signUp(body) {
    ensure(body && typeof body === 'object' && !Array.isArray(body), 'Invalid signup request.');
    const email = str(body.email, 254, true).toLowerCase();
    ensure(emailPattern.test(email), 'Enter a valid email address.');
    const passwordHash = hashPassword(body.password, ensure);
    const fullName = str(body.fullName, 80, true);
    const role = body.role == null ? 'traveler' : str(body.role, 32);
    ensure(allowedRoles.has(role), 'Choose a supported account type.');
    const id = randomUUID();
    const rawUsername = body.username == null ? '' : str(body.username, 24).toLowerCase();
    const username = rawUsername || `traveler_${id.slice(0, 8)}`;
    ensure(handlePattern.test(username), 'Use 3 to 24 letters, numbers, or underscores.');
    const now = new Date().toISOString();
    const userMeta = { full_name: fullName, username, account_type: role };
    const appMeta = { provider: 'email' };

    db.exec('BEGIN IMMEDIATE');
    try {
      ensure(!getUserByEmail.get(email), 'An account with this email already exists.', 409);
      social.reserveHandle(id, username);
      insertUser.run(id, email, passwordHash, now, JSON.stringify(userMeta), JSON.stringify(appMeta), now, now);
      const row = getUserById.get(id);
      const account = principal(toUser(row));
      upsertAuthor.run(id, JSON.stringify(social.author(account.profile, { reserve: true })));
      const result = issueSession(row);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function signIn(body) {
    ensure(body && typeof body === 'object' && !Array.isArray(body), 'Invalid sign-in request.');
    const email = str(body.email, 254, true).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    ensure(email && password, 'Enter your email and password.');
    const row = getUserByEmail.get(email);
    ensure(row && verifyPassword(password, row.password_hash), 'Invalid email or password.', 401);
    if (isClosed(row.id)) throw new InputError('This Nomadspace account is closed.', 410);
    return issueSession(row);
  }

  function authenticate(header) {
    if (!header || !/^Bearer [A-Za-z0-9._-]+$/.test(header) || header.length > 8192) return null;
    const row = getSessionUser.get(sha256(header.slice(7)), new Date().toISOString());
    if (!row) return null;
    if (isClosed(row.id)) throw new InputError('This Nomadspace account is closed.', 410);
    return toUser(row);
  }

  function signOut(header) {
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      deleteSession.run(sha256(header.slice(7)));
    }
    return { ok: true };
  }

  function revokeUserSessions(userId) {
    deleteUserSessions.run(userId);
  }

  function sanitizeProfileDetails(details, fallbackUsername) {
    if (!details || typeof details !== 'object' || Array.isArray(details)) return {};
    const list = (value, maxItems, maxLen) => Array.isArray(value)
      ? value.filter(item => typeof item === 'string').map(item => item.trim().slice(0, maxLen)).filter(Boolean).slice(0, maxItems)
      : [];
    const allowedPublic = new Set(['homeCity', 'bio', 'languagesSpoken']);
    const username = typeof details.username === 'string' && details.username.trim()
      ? details.username.trim().toLowerCase()
      : fallbackUsername;
    return {
      fullName: str(details.fullName ?? '', 80),
      username,
      avatarUrl: str(details.avatarUrl ?? '', 2048),
      bio: str(details.bio ?? '', 320),
      homeCity: str(details.homeCity ?? '', 80),
      languagesSpoken: list(details.languagesSpoken, 8, 40),
      guideCircuits: list(details.guideCircuits, 12, 60),
      publicFields: list(details.publicFields, 3, 24).filter(field => allowedPublic.has(field)),
    };
  }

  function updateUser(userId, body) {
    ensure(body && typeof body === 'object' && !Array.isArray(body), 'Invalid profile update.');
    const row = getUserById.get(userId);
    ensure(row, 'Account not found.', 404);
    const currentMeta = JSON.parse(row.user_metadata || '{}');
    const appMeta = JSON.parse(row.app_metadata || '{}');
    const nextMeta = { ...currentMeta };

    if (body.account_type !== undefined && appMeta.role !== 'admin') {
      const role = str(body.account_type, 32);
      ensure(allowedRoles.has(role), 'Choose a supported account type.');
      nextMeta.account_type = role;
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      if (body.safarnama_profile !== undefined) {
        const sanitized = sanitizeProfileDetails(body.safarnama_profile, currentMeta.username || `traveler_${userId.slice(0, 8)}`);
        if (sanitized.username) {
          social.reserveHandle(userId, sanitized.username);
          nextMeta.username = sanitized.username;
        }
        if (sanitized.fullName) nextMeta.full_name = sanitized.fullName;
        nextMeta.safarnama_profile = sanitized;
      }
      const now = new Date().toISOString();
      updateUserRow.run(JSON.stringify(nextMeta), now, userId);
      const updatedRow = getUserById.get(userId);
      const user = toUser(updatedRow);
      const account = principal(user);
      upsertAuthor.run(userId, JSON.stringify(social.author(account.profile, { reserve: true })));
      db.exec('COMMIT');
      return user;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function changePassword(userId, body, header) {
    ensure(body && typeof body === 'object' && !Array.isArray(body), 'Invalid password change request.');
    const row = getUserById.get(userId);
    ensure(row, 'Account not found.', 404);
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    ensure(verifyPassword(currentPassword, row.password_hash), 'Current password is incorrect.', 401);
    const nextHash = hashPassword(body.newPassword, ensure);
    const now = new Date().toISOString();
    updatePasswordRow.run(nextHash, now, userId);
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      deleteOtherSessions.run(userId, sha256(header.slice(7)));
    }
    return { ok: true, user: toUser(getUserById.get(userId)) };
  }

  return {
    signUp,
    signIn,
    authenticate,
    signOut,
    revokeUserSessions,
    updateUser,
    changePassword,
  };
}
