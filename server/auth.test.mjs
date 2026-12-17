import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from './index.mjs';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

function close(server) {
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

test('local SQLite auth handles signup, signin, profile updates, password changes, persistence, and closure', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'nomadspace-auth-'));
  let app;
  try {
    app = await createApp({ dataDir, distDir: join(dataDir, 'empty-dist'), reserveMiB: 0 });
    let url = await listen(app);

    const api = (path, { method = 'GET', token, body } = {}) => fetch(url + '/api/' + path, {
      method,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });

    const signupRes = await api('auth/signup', {
      method: 'POST',
      body: { email: 'Asha@Example.com', password: 'password123', fullName: 'Asha Rao', username: 'asha_travels', role: 'traveler' },
    });
    assert.equal(signupRes.status, 201);
    const signup = await signupRes.json();
    assert.equal(signup.user.email, 'asha@example.com');
    assert.equal(signup.user.user_metadata.username, 'asha_travels');
    assert.ok(signup.session.access_token);

    const token = signup.session.access_token;
    assert.equal((await api('auth/me', { token })).status, 200);
    assert.equal((await api('auth/me', { token: 'invalid-token' })).status, 401);

    const dupEmail = await api('auth/signup', {
      method: 'POST',
      body: { email: 'asha@example.com', password: 'password123', fullName: 'Other', username: 'other_user', role: 'traveler' },
    });
    assert.equal(dupEmail.status, 409);

    const dupHandle = await api('auth/signup', {
      method: 'POST',
      body: { email: 'other@example.com', password: 'password123', fullName: 'Other', username: 'ASHA_TRAVELS', role: 'traveler' },
    });
    assert.equal(dupHandle.status, 409);

    const profileRes = await api('auth/me', {
      method: 'PUT',
      token,
      body: {
        account_type: 'admin',
        safarnama_profile: { fullName: 'Asha R.', username: 'asha_rao', homeCity: 'Bengaluru', bio: 'Mountain routes' },
      },
    });
    assert.equal(profileRes.status, 400);

    const validProfileRes = await api('auth/me', {
      method: 'PUT',
      token,
      body: {
        account_type: 'local_guide',
        safarnama_profile: { fullName: 'Asha R.', username: 'asha_rao', homeCity: 'Bengaluru', bio: 'Mountain routes' },
      },
    });
    assert.equal(validProfileRes.status, 200);
    const updated = await validProfileRes.json();
    assert.equal(updated.user.user_metadata.account_type, 'local_guide');
    assert.equal(updated.user.user_metadata.username, 'asha_rao');

    const postId = randomUUID();
    const postRes = await api(`public/posts/${postId}`, {
      method: 'PUT',
      token,
      body: { format: 'quick_tip', spotName: 'Hampi', caption: 'Sunrise from Matanga Hill' },
    });
    assert.equal(postRes.status, 200);

    const badPass = await api('auth/password', {
      method: 'POST',
      token,
      body: { currentPassword: 'wrong-password', newPassword: 'newpassword456' },
    });
    assert.equal(badPass.status, 401);

    const goodPass = await api('auth/password', {
      method: 'POST',
      token,
      body: { currentPassword: 'password123', newPassword: 'newpassword456' },
    });
    assert.equal(goodPass.status, 200);

    assert.equal((await api('auth/signout', { method: 'POST', token })).status, 200);
    assert.equal((await api('auth/me', { token })).status, 401);

    await close(app);
    app = await createApp({ dataDir, distDir: join(dataDir, 'empty-dist'), reserveMiB: 0 });
    url = await listen(app);

    const oldSignin = await api('auth/signin', {
      method: 'POST',
      body: { email: 'asha@example.com', password: 'password123' },
    });
    assert.equal(oldSignin.status, 401);

    const newSignin = await api('auth/signin', {
      method: 'POST',
      body: { email: 'asha@example.com', password: 'newpassword456' },
    });
    assert.equal(newSignin.status, 200);
    const resumed = await newSignin.json();
    assert.equal(resumed.user.user_metadata.safarnama_profile.homeCity, 'Bengaluru');

    const boot = await (await api('bootstrap', { token: resumed.session.access_token })).json();
    assert.equal(boot.posts.find(item => item.id === postId)?.spotName, 'Hampi');

    const closeRes = await api('me/closeAccount', {
      method: 'POST',
      token: resumed.session.access_token,
      body: { choice: 'remove', confirmation: 'CLOSE' },
    });
    assert.equal(closeRes.status, 200);
    assert.equal((await api('auth/me', { token: resumed.session.access_token })).status, 401);
    assert.equal((await api('auth/signin', {
      method: 'POST',
      body: { email: 'asha@example.com', password: 'newpassword456' },
    })).status, 410);
  } finally {
    if (app?.listening) await close(app);
    await rm(dataDir, { recursive: true, force: true });
  }
});
