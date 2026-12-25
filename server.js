const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const { Pool } = require('pg');

const plans = {
  monthly: { label: 'Monthly', months: 1 },
  quarterly: { label: '3 Months', months: 3 },
  halfyearly: { label: '6 Months', months: 6 },
  yearly: { label: 'Yearly', months: 12 }
};
const defaultFees = { monthly: 500, quarterly: 1300, halfyearly: 2400, yearly: 4500 };
const sessionCookie = 'bsgym_session';
const sessionDurationSeconds = 8 * 60 * 60;
const loginAttempts = new Map();
const publicDirectory = path.join(__dirname, 'public');

function json(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk;
      if (data.length > 16_384) {
        reject(Object.assign(new Error('Request body is too large'), { status: 413 }));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(data || '{}'));
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sign(value, secret) {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

function createSession(secret) {
  const payload = Buffer.from(JSON.stringify({
    exp: Math.floor(Date.now() / 1000) + sessionDurationSeconds,
    nonce: randomBytes(16).toString('base64url')
  })).toString('base64url');
  return `${payload}.${sign(payload, secret)}`;
}

function validSession(token, secret) {
  if (!token || token.length > 1024) return false;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) return false;
  const expected = Buffer.from(sign(payload, secret));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString()).exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

function cookieOptions(secure) {
  return `Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionDurationSeconds}${secure ? '; Secure' : ''}`;
}

function getCookie(req, name) {
  const cookies = (req.headers.cookie || '').split(';');
  const match = cookies.map(part => part.trim()).find(part => part.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : '';
}

function publicMember(row) {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    age: row.age,
    gender: row.gender,
    address: row.address,
    plan: row.plan,
    fee: Number(row.fee),
    joined: row.joined,
    status: row.status,
    paid: row.paid,
    nextDue: row.next_due
  };
}

function isValidRegistration(body) {
  return body !== null && typeof body === 'object' && !Array.isArray(body) &&
    typeof body.name === 'string' && body.name.trim().length > 0 && body.name.trim().length <= 100 &&
    typeof body.phone === 'string' && /^\d{10}$/.test(body.phone) &&
    Number.isInteger(Number(body.age)) && Number(body.age) >= 10 && Number(body.age) <= 90 &&
    ['Male', 'Female', 'Other'].includes(body.gender) &&
    typeof body.address === 'string' && body.address.length <= 300 &&
    Object.hasOwn(plans, body.plan) &&
    Number.isInteger(Number(body.fee)) && Number(body.fee) >= 0 && Number(body.fee) <= 1_000_000;
}

function createServer({ pool, ownerPassword, sessionSecret, secureCookies = false }) {
  if (!pool) throw new Error('A PostgreSQL pool is required');
  if (!ownerPassword || !sessionSecret || sessionSecret.length < 32) {
    throw new Error('OWNER_PASSWORD and a SESSION_SECRET of at least 32 characters are required');
  }

  return http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");

    const url = new URL(req.url, 'http://localhost');
    const method = req.method;
    const isApi = url.pathname.startsWith('/api/');
    if (isApi) res.setHeader('Cache-Control', 'no-store');

    if (isApi && ['POST', 'PATCH', 'DELETE'].includes(method)) {
      const origin = req.headers.origin;
      if (origin) {
        try {
          if (new URL(origin).host !== req.headers.host) return json(res, 403, { error: 'Cross-origin request denied' });
        } catch {
          return json(res, 403, { error: 'Cross-origin request denied' });
        }
      }
    }

    if (method === 'POST' && url.pathname === '/api/register') {
      let body;
      try {
        body = await readBody(req);
      } catch (error) {
        return json(res, error.status || 400, { error: error.message });
      }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        return json(res, 400, { error: 'Please check the registration details and try again.' });
      }
      if (!isValidRegistration(body)) {
        return json(res, 400, { error: 'Please check the registration details and try again.' });
      }
      try {
        const result = await pool.query(
          `INSERT INTO members (name, phone, age, gender, address, plan, fee)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, name, phone, age, gender, address, plan, fee, joined, status, paid, next_due`,
          [body.name.trim(), body.phone, Number(body.age), body.gender, body.address.trim(), body.plan, Number(body.fee)]
        );
        return json(res, 201, { member: publicMember(result.rows[0]) });
      } catch (error) {
        if (error.code === '23505') return json(res, 409, { error: 'This mobile number is already registered. Please contact the gym owner.' });
        console.error('Could not save registration:', error.message);
        return json(res, 500, { error: 'Registration could not be saved. Please try again later.' });
      }
    }

    if (method === 'POST' && url.pathname === '/api/owner/login') {
      const now = Date.now();
      const ip = req.socket.remoteAddress || 'unknown';
      const attempt = loginAttempts.get(ip);
      if (attempt && attempt.until > now && attempt.count >= 5) {
        return json(res, 429, { error: 'Too many login attempts. Please try again in 15 minutes.' });
      }
      let body;
      try {
        body = await readBody(req);
      } catch (error) {
        return json(res, error.status || 400, { error: error.message });
      }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        return json(res, 400, { error: 'Invalid login request.' });
      }
      const supplied = sign(String(body.password || ''), sessionSecret);
      const expected = sign(ownerPassword, sessionSecret);
      if (!timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
        if (!attempt || attempt.until <= now) loginAttempts.set(ip, { count: 1, until: now + 15 * 60 * 1000 });
        else attempt.count++;
        return json(res, 401, { error: 'Incorrect owner password.' });
      }
      loginAttempts.delete(ip);
      return json(res, 200, { ok: true }, {
        'Set-Cookie': `${sessionCookie}=${createSession(sessionSecret)}; ${cookieOptions(secureCookies)}`
      });
    }

    if (method === 'POST' && url.pathname === '/api/owner/logout') {
      return json(res, 200, { ok: true }, {
        'Set-Cookie': `${sessionCookie}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookies ? '; Secure' : ''}`
      });
    }

    if (url.pathname.startsWith('/api/owner/')) {
      if (!validSession(getCookie(req, sessionCookie), sessionSecret)) {
        return json(res, 401, { error: 'Owner login required.' });
      }
      if (method === 'GET' && url.pathname === '/api/owner/members') {
        try {
          const result = await pool.query(
            `SELECT id, name, phone, age, gender, address, plan, fee, joined, status, paid, next_due
             FROM members ORDER BY joined DESC`
          );
          return json(res, 200, { members: result.rows.map(publicMember) });
        } catch (error) {
          console.error('Could not load registrations:', error.message);
          return json(res, 500, { error: 'Registrations could not be loaded.' });
        }
      }
      const action = url.pathname.match(/^\/api\/owner\/members\/(\d+)\/(paid|delete)$/);
      if (action && method === 'POST' && action[2] === 'paid') {
        try {
          const result = await pool.query(
            `UPDATE members
             SET paid = NOW(),
                 status = 'active',
                 next_due = (GREATEST(COALESCE(next_due, NOW()), NOW()) +
                   CASE plan
                     WHEN 'monthly' THEN INTERVAL '1 month'
                     WHEN 'quarterly' THEN INTERVAL '3 months'
                     WHEN 'halfyearly' THEN INTERVAL '6 months'
                     WHEN 'yearly' THEN INTERVAL '12 months'
                   END)
             WHERE id = $1
             RETURNING id, name, phone, age, gender, address, plan, fee, joined, status, paid, next_due`,
            [Number(action[1])]
          );
          if (!result.rowCount) return json(res, 404, { error: 'Member not found.' });
          return json(res, 200, { member: publicMember(result.rows[0]) });
        } catch (error) {
          console.error('Could not confirm payment:', error.message);
          return json(res, 500, { error: 'Payment could not be confirmed.' });
        }
      }
      if (action && method === 'DELETE' && action[2] === 'delete') {
        try {
          const result = await pool.query('DELETE FROM members WHERE id = $1', [Number(action[1])]);
          if (!result.rowCount) return json(res, 404, { error: 'Member not found.' });
          return json(res, 204, {});
        } catch (error) {
          console.error('Could not delete registration:', error.message);
          return json(res, 500, { error: 'Registration could not be deleted.' });
        }
      }
      return json(res, 404, { error: 'Not found.' });
    }

    if (isApi) return json(res, 404, { error: 'Not found.' });
    if (method !== 'GET' && method !== 'HEAD') return json(res, 405, { error: 'Method not allowed.' });

    const filePath = url.pathname === '/' ? path.join(publicDirectory, 'index.html') :
      path.resolve(publicDirectory, `.${decodeURIComponent(url.pathname)}`);
    if (!filePath.startsWith(`${publicDirectory}${path.sep}`)) return json(res, 404, { error: 'Not found.' });
    fs.readFile(filePath, (error, content) => {
      if (error) return json(res, 404, { error: 'Not found.' });
      const type = filePath.endsWith('.js') ? 'text/javascript; charset=utf-8' :
        filePath.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8';
      res.writeHead(200, { 'Content-Type': type });
      res.end(method === 'HEAD' ? undefined : content);
    });
  });
}

async function initializeDatabase(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS members (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      phone CHAR(10) NOT NULL UNIQUE,
      age SMALLINT NOT NULL CHECK (age BETWEEN 10 AND 90),
      gender VARCHAR(10) NOT NULL CHECK (gender IN ('Male', 'Female', 'Other')),
      address VARCHAR(300) NOT NULL DEFAULT '',
      plan VARCHAR(20) NOT NULL CHECK (plan IN ('monthly', 'quarterly', 'halfyearly', 'yearly')),
      fee INTEGER NOT NULL CHECK (fee BETWEEN 0 AND 1000000),
      joined TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active')),
      paid TIMESTAMPTZ,
      next_due TIMESTAMPTZ
    )
  `);
}

function readConfig(env = process.env) {
  const required = ['DATABASE_URL', 'OWNER_PASSWORD', 'SESSION_SECRET'];
  const missing = required.filter(key => !env[key] || !env[key].trim());
  if (missing.length) {
    throw new Error(`Missing required environment variable${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.`);
  }
  if (env.SESSION_SECRET.length < 32) {
    throw new Error('SESSION_SECRET must be at least 32 characters long.');
  }
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a valid port number between 1 and 65535.');
  }
  return {
    databaseUrl: env.DATABASE_URL,
    ownerPassword: env.OWNER_PASSWORD,
    sessionSecret: env.SESSION_SECRET,
    databaseSsl: env.DATABASE_SSL === 'true',
    secureCookies: env.NODE_ENV === 'production',
    port
  };
}

async function start(env = process.env) {
  const config = readConfig(env);
  const pool = new Pool({
    connectionString: config.databaseUrl,
    ssl: config.databaseSsl ? true : undefined
  });
  try {
    await initializeDatabase(pool);
    const server = createServer({
      pool,
      ownerPassword: config.ownerPassword,
      sessionSecret: config.sessionSecret,
      secureCookies: config.secureCookies
    });
    server.listen(config.port, () => console.log(`BS Gym Center is listening on port ${config.port}`));
    server.on('close', () => pool.end());
  } catch (error) {
    await pool.end();
    throw error;
  }
}

if (require.main === module) {
  start().catch(error => {
    console.error(`Could not start BS Gym Center: ${error.message || error.code || 'Unknown startup error'}`);
    if (error.code) console.error(`Database/client error code: ${error.code}`);
    if (error.syscall) console.error(`System call: ${error.syscall}`);
    if (error.address) console.error(`Address: ${error.address}`);
    if (error.port) console.error(`Port: ${error.port}`);
    process.exitCode = 1;
  });
}

module.exports = { createServer, initializeDatabase, readConfig, plans, defaultFees };
