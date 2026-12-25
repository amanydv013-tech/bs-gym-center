const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer, readConfig } = require('../server');

const ownerPassword = 'private-test-password';
const sessionSecret = '0123456789abcdef0123456789abcdef';

test('startup configuration errors identify missing or weak deployment settings', () => {
  assert.throws(() => readConfig({}), /DATABASE_URL, OWNER_PASSWORD, SESSION_SECRET/);
  assert.throws(() => readConfig({
    DATABASE_URL: 'postgres://db.example/test',
    OWNER_PASSWORD: 'private-test-password',
    SESSION_SECRET: 'too-short'
  }), /SESSION_SECRET must be at least 32 characters/);
  assert.equal(readConfig({
    DATABASE_URL: 'postgres://db.example/test',
    OWNER_PASSWORD: 'private-test-password',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef',
    NODE_ENV: 'production',
    DATABASE_SSL: 'true',
    PORT: '8080'
  }).port, 8080);
});

async function startServer(pool) {
  const server = createServer({ pool, ownerPassword, sessionSecret });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

test('public registration is saved and only shown after owner authentication', async t => {
  const stored = [];
  const pool = {
    async query(sql, params = []) {
      if (sql.startsWith('INSERT INTO members')) {
        const [name, phone, age, gender, address, plan, fee] = params;
        const member = { id: 1, name, phone, age, gender, address, plan, fee, joined: new Date(), status: 'pending', paid: null, next_due: null };
        stored.push(member);
        return { rows: [member], rowCount: 1 };
      }
      if (sql.includes('FROM members ORDER BY joined DESC')) return { rows: stored, rowCount: stored.length };
      throw new Error(`Unexpected query: ${sql}`);
    }
  };
  const app = await startServer(pool);
  t.after(app.close);

  const registration = await fetch(`${app.baseUrl}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Asha Singh', phone: '9876543210', age: 28, gender: 'Female',
      address: 'Bhongaon', plan: 'monthly', fee: 500
    })
  });
  assert.equal(registration.status, 201);
  assert.equal((await registration.json()).member.name, 'Asha Singh');

  const locked = await fetch(`${app.baseUrl}/api/owner/members`);
  assert.equal(locked.status, 401);

  const login = await fetch(`${app.baseUrl}/api/owner/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'null'
  });
  assert.equal(login.status, 400);

  const authorizedLogin = await fetch(`${app.baseUrl}/api/owner/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ownerPassword })
  });
  assert.equal(authorizedLogin.status, 200);
  const cookie = authorizedLogin.headers.get('set-cookie').split(';')[0];
  const dashboard = await fetch(`${app.baseUrl}/api/owner/members`, { headers: { Cookie: cookie } });
  assert.equal(dashboard.status, 200);
  assert.equal((await dashboard.json()).members[0].phone, '9876543210');
});

test('registration rejects invalid input without writing to the database', async t => {
  const pool = { query: async () => { throw new Error('Database should not be called'); } };
  const app = await startServer(pool);
  t.after(app.close);

  const response = await fetch(`${app.baseUrl}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '<script>', phone: '123', age: 8, gender: 'Female', address: '', plan: 'monthly', fee: -1 })
  });
  assert.equal(response.status, 400);
  const nullResponse = await fetch(`${app.baseUrl}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'null'
  });
  assert.equal(nullResponse.status, 400);
});
