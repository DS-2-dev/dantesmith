import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import worker, { MAX_CLICKS, MAX_SECONDS, SITE, clean, sameSecret } from '../src/index.js';

/* D1's prepare/bind/first/all/run, over an in-memory SQLite with the real
   schema. Nothing here ever touches the live database. */
function memoryD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const statement = (sql, args = []) => ({
    bind: (...next) => statement(sql, next),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
  });
  return { prepare: (sql) => statement(sql), raw: db };
}

let env;
beforeEach(() => { env = { DB: memoryD1(), ADMIN_TOKEN: 'test-token', SALT: 'test-salt' }; });

const call = (method, path, { origin = SITE, ip = '203.0.113.7', body, auth } = {}) => {
  const headers = {};
  if (origin) headers.Origin = origin;
  if (ip) headers['CF-Connecting-IP'] = ip;
  if (auth) headers.Authorization = auth;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return worker.fetch(new Request('https://guestbook.test' + path, {
    method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  }), env);
};
describe('helpers', () => {
  it('clean strips control characters and squeezes space', () => {
    assert.equal(clean('  a\u0000b   c\n\n\n\nd  ', 99), 'ab c\n\nd');
    assert.equal(clean(undefined, 9), '');
  });

  it('sameSecret matches only the exact secret', async () => {
    assert.equal(await sameSecret('abc', 'abc'), true);
    assert.equal(await sameSecret('abd', 'abc'), false);
    assert.equal(await sameSecret('', ''), false);
  });
});

it('no longer reads, takes or deletes messages', async () => {
  assert.equal((await call('GET', '/messages')).status, 404);
  assert.equal((await call('POST', '/messages', { body: { body: 'hi' } })).status, 404);
  assert.equal((await call('DELETE', '/messages/1', { auth: 'Bearer test-token' })).status, 404);
});

it('answers anything else with 404', async () => {
  assert.equal((await call('GET', '/nope')).status, 404);
});

/* A request as Cloudflare hands it over, with its `cf` details. */
const beacon = (body, { origin = SITE, ip = '203.0.113.7', ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1', cf, part = '' } = {}) => {
  const headers = { 'Content-Type': 'text/plain', 'User-Agent': ua };
  if (origin) headers.Origin = origin;
  if (ip) headers['CF-Connecting-IP'] = ip;
  const req = new Request('https://guestbook.test/visit' + part, { method: 'POST', headers, body: JSON.stringify(body) });
  if (cf) Object.defineProperty(req, 'cf', { value: cf });
  return worker.fetch(req, env);
};
const visits = () => env.DB.raw.prepare('SELECT * FROM visits').all();
const clicks = () => env.DB.raw.prepare('SELECT * FROM clicks').all();
const VIEW = '0f8e2c1a-1b2c-4d5e-8f90-123456789abc';
const admin = (auth = 'Bearer test-token') => call('GET', '/admin/data', { auth });

describe('visits', () => {
  it('counts a page view with where it came from', async () => {
    const res = await beacon({ path: '/oct/', referrer: 'https://www.instagram.com/' },
      { cf: { city: 'Ogden', region: 'Utah', country: 'US', asOrganization: 'Comcast Cable' } });
    assert.equal(res.status, 204);
    const [v] = visits();
    assert.equal(v.path, '/oct/');
    assert.equal(v.referrer, 'https://www.instagram.com/');
    assert.equal(v.city, 'Ogden');
    assert.equal(v.network, 'Comcast Cable');
    assert.equal(v.device, 'iPhone Safari');
    assert.notEqual(v.ip_hash, '203.0.113.7');
  });

  it('counts the same visitor on the same page once per gap', async () => {
    await beacon({ path: '/' });
    await beacon({ path: '/' });
    await beacon({ path: '/nov/' });
    await beacon({ path: '/' }, { ip: '198.51.100.2' });
    assert.equal(visits().length, 3);
  });

  it('keeps the tag a shared link carried', async () => {
    await beacon({ path: '/', from: 'resume', view: VIEW });
    assert.equal(visits()[0].tag, 'resume');
  });

  it('keeps the longest time a view reports, within reason', async () => {
    await beacon({ path: '/', view: VIEW });
    await beacon({ view: VIEW, seconds: 40 }, { part: '/time' });
    await beacon({ view: VIEW, seconds: 12 }, { part: '/time' });
    assert.equal(visits()[0].seconds, 40);
    await beacon({ view: VIEW, seconds: 1e9 }, { part: '/time' });
    assert.equal(visits()[0].seconds, MAX_SECONDS);
  });

  it('logs what was done on a view, capped', async () => {
    await beacon({ path: '/', view: VIEW });
    await beacon({ view: VIEW, what: 'clicked Résumé' }, { part: '/did' });
    await beacon({ view: 'not-a-real-view', what: 'x' }, { part: '/did' });
    assert.deepEqual(clicks().map((c) => c.what), ['clicked Résumé']);
    for (let i = 0; i < MAX_CLICKS + 5; i++) await beacon({ view: VIEW, what: 'opened ' + i }, { part: '/did' });
    assert.equal(clicks().length, MAX_CLICKS);
  });

  it('hands a reload the visit it repeats, so its time still lands', async () => {
    await beacon({ path: '/', view: VIEW });
    const again = 'aaaaaaaa-1b2c-4d5e-8f90-123456789abc';
    await beacon({ path: '/', view: again, from: 'linkedin-dm' });
    await beacon({ view: again, seconds: 9 }, { part: '/time' });
    const [v] = visits();
    assert.equal(visits().length, 1);
    assert.equal(v.seconds, 9);
    assert.equal(v.tag, 'linkedin-dm');
  });

  it('takes later pings only from the site', async () => {
    await beacon({ path: '/', view: VIEW });
    await beacon({ view: VIEW, seconds: 30 }, { part: '/time', origin: 'https://elsewhere.example' });
    await beacon({ view: VIEW, what: 'x' }, { part: '/did', origin: 'https://elsewhere.example' });
    assert.equal(visits()[0].seconds, null);
    assert.equal(clicks().length, 0);
  });

  it('ignores bots and other sites', async () => {
    await beacon({ path: '/' }, { ua: 'Googlebot/2.1' });
    await beacon({ path: '/' }, { origin: 'https://elsewhere.example' });
    assert.equal(visits().length, 0);
  });
});

describe('admin', () => {
  it('keeps the details of messages and visits behind the token', async () => {
    await beacon({ path: '/' });
    env.DB.raw.prepare("INSERT INTO messages (name, body, created_at, ip_hash) SELECT 'guest', 'hi', at, ip_hash FROM visits").run();
    assert.equal((await admin('Bearer wrong')).status, 401);
    const data = await (await admin()).json();
    assert.equal(data.messages.length, 1);
    assert.equal(data.totals.all_time, 1);
    assert.equal(data.messages[0].visitor, data.visits[0].visitor);
    assert.equal('id' in data.visits[0], false);
  });

  it('refuses everyone when no token is set', async () => {
    env.ADMIN_TOKEN = undefined;
    assert.equal((await admin('Bearer ')).status, 401);
  });

  it('shows each visit with its time and what was done', async () => {
    await beacon({ path: '/', view: VIEW, from: 'resume' });
    await beacon({ view: VIEW, what: 'opened Outfitr' }, { part: '/did' });
    await beacon({ view: VIEW, seconds: 75 }, { part: '/time' });
    const [v] = (await (await admin()).json()).visits;
    assert.equal(v.tag, 'resume');
    assert.equal(v.seconds, 75);
    assert.deepEqual(v.did.map((d) => d.what), ['opened Outfitr']);
  });
});
