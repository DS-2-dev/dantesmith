import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import worker, { BODY_MAX, COOLDOWN, HOURLY_MAX, MAX_CLICKS, MAX_SECONDS, NAME_MAX, SITE, clean, isShi, sameSecret } from '../src/index.js';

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
const post = (body, opts) => call('POST', '/messages', { body, ...opts });
const read = async () => (await (await call('GET', '/messages')).json()).messages;
/* Moves every stored message back in time, as if they were posted earlier. */
const age = (seconds) => env.DB.raw.prepare('UPDATE messages SET created_at = ?').run(new Date(Date.now() - seconds * 1000).toISOString());

describe('posting', () => {
  it('saves a message and hands it back with its id', async () => {
    const res = await post({ name: 'dante', body: 'hello' });
    assert.equal(res.status, 201);
    const { message } = await res.json();
    assert.equal(message.name, 'dante');
    assert.equal(message.body, 'hello');
    assert.deepEqual((await read()).map((m) => m.id), [message.id]);
  });

  it('calls a nameless visitor guest', async () => {
    const { message } = await (await post({ body: 'hi' })).json();
    assert.equal(message.name, 'guest');
  });

  it('cuts names and messages to length', async () => {
    const { message } = await (await post({ name: 'n'.repeat(99), body: 'b'.repeat(999) })).json();
    assert.equal(message.name.length, NAME_MAX);
    assert.equal(message.body.length, BODY_MAX);
  });

  it('refuses an empty message', async () => {
    assert.equal((await post({ body: '   ' })).status, 400);
    assert.equal((await read()).length, 0);
  });

  it('refuses a body that is not JSON', async () => {
    assert.equal((await post('{nope')).status, 400);
  });

  it('only takes messages from the site and from localhost', async () => {
    assert.equal((await post({ body: 'hi' }, { origin: 'https://elsewhere.example' })).status, 403);
    assert.equal((await post({ body: 'hi' }, { origin: null })).status, 403);
    assert.equal((await post({ body: 'hi' }, { origin: 'http://localhost:8765' })).status, 201);
  });

  it('tells a bot that filled the hidden field it worked, and saves nothing', async () => {
    const res = await post({ body: 'buy now', website: 'spam.example' });
    assert.equal(res.status, 200);
    assert.equal((await read()).length, 0);
  });
});

describe('slowing down', () => {
  it('holds one visitor to one message per cooldown', async () => {
    assert.equal((await post({ body: 'one' })).status, 201);
    const res = await post({ body: 'two' });
    assert.equal(res.status, 429);
    assert.equal((await res.json()).wait, COOLDOWN);
    age(COOLDOWN + 1);
    assert.equal((await post({ body: 'three' })).status, 201);
  });

  it('keeps visitors apart', async () => {
    assert.equal((await post({ body: 'a' }, { ip: '203.0.113.1' })).status, 201);
    assert.equal((await post({ body: 'b' }, { ip: '203.0.113.2' })).status, 201);
  });

  it('does not lump visitors with no known address together', async () => {
    assert.equal((await post({ body: 'a' }, { ip: null })).status, 201);
    assert.equal((await post({ body: 'b' }, { ip: null })).status, 201);
  });

  it('stops everyone once the hour is full', async () => {
    const insert = env.DB.raw.prepare("INSERT INTO messages (name, body, created_at, ip_hash) VALUES ('x', 'x', ?, 'x')");
    for (let i = 0; i < HOURLY_MAX; i++) insert.run(new Date().toISOString());
    assert.equal((await post({ body: 'late' }, { ip: '198.51.100.9' })).status, 429);
    age(3601);
    assert.equal((await post({ body: 'next hour' }, { ip: '198.51.100.9' })).status, 201);
  });
});

describe('reading', () => {
  it('lists oldest first and never shows who posted', async () => {
    await post({ body: 'first' }, { ip: '203.0.113.1' });
    await post({ body: 'second' }, { ip: '203.0.113.2' });
    const messages = await read();
    assert.deepEqual(messages.map((m) => m.body), ['first', 'second']);
    assert.deepEqual(Object.keys(messages[0]).sort(), ['at', 'body', 'id', 'name']);
  });

  it('lets the site read across origins', async () => {
    const res = await call('GET', '/messages');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), SITE);
  });
});

describe('deleting', () => {
  it('needs the admin token', async () => {
    const { message } = await (await post({ body: 'keep me' })).json();
    assert.equal((await call('DELETE', `/messages/${message.id}`)).status, 401);
    assert.equal((await call('DELETE', `/messages/${message.id}`, { auth: 'Bearer wrong' })).status, 401);
    assert.equal((await read()).length, 1);
  });

  it('removes exactly the message asked for', async () => {
    const { message: a } = await (await post({ body: 'a' }, { ip: '203.0.113.1' })).json();
    await post({ body: 'b' }, { ip: '203.0.113.2' });
    assert.equal((await call('DELETE', `/messages/${a.id}`, { auth: 'Bearer test-token' })).status, 200);
    assert.deepEqual((await read()).map((m) => m.body), ['b']);
  });

  it('refuses everyone when no token is set', async () => {
    env.ADMIN_TOKEN = undefined;
    assert.equal((await call('DELETE', '/messages/1', { auth: 'Bearer ' })).status, 401);
  });
});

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
    await post({ body: 'hi' });
    await beacon({ path: '/' });
    assert.equal((await admin('Bearer wrong')).status, 401);
    const data = await (await admin()).json();
    assert.equal(data.messages.length, 1);
    assert.equal(data.totals.all_time, 1);
    assert.equal(data.messages[0].visitor, data.visits[0].visitor);
    assert.equal('id' in data.visits[0], false);
    assert.equal('city' in (await read())[0], false);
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

/* The game: a "shi" on the board marks whoever sent it, by hashed address,
   until they leave a real message. */
const game = (opts) => call('GET', '/game', opts);
describe('the game', () => {
  it('knows a shi when it sees one', () => {
    for (const b of ['shi', 'SHI', 'shii', 'shi.', ' sHi!! ', 'shit']) assert.equal(isShi(b), true, b);
    for (const b of ['hi', 'shine', 'shi is short for shit', 'yo', 'nice site']) assert.equal(isShi(b), false, b);
  });

  it('still posts a shi, and says the game is on', async () => {
    const res = await post({ body: 'shi' });
    assert.equal(res.status, 201);
    const data = await res.json();
    assert.equal(data.message.body, 'shi');
    assert.equal(data.game, true);
  });

  it('marks the one who wrote it and nobody else', async () => {
    assert.equal((await (await game()).json()).game, false);
    await post({ body: 'shi' });
    assert.equal((await (await game()).json()).game, true);
    assert.equal((await (await game({ ip: '198.51.100.2' })).json()).game, false);
    assert.equal((await (await game({ ip: null })).json()).game, false);
  });

  it('tells a marked visitor where they are and on what, from the request alone', async () => {
    await post({ body: 'shi' });
    const req = new Request('https://guestbook.test/game', { headers: { Origin: SITE, 'CF-Connecting-IP': '203.0.113.7',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36' } });
    Object.defineProperty(req, 'cf', { value: { city: 'Ogden' } });
    const data = await (await worker.fetch(req, env)).json();
    assert.deepEqual(data, { game: true, city: 'Ogden', device: 'Windows Chrome' });
    assert.equal((await game({ origin: SITE })).headers.get('Access-Control-Allow-Origin'), SITE);
  });

  it('lets them go once they write something real', async () => {
    await post({ body: 'shi' });
    age(COOLDOWN + 1);
    const data = await (await post({ body: 'ok fine, cool site' })).json();
    assert.equal(data.free, true);
    assert.equal((await (await game()).json()).game, false);
  });

  it('says nothing about the game to everyone else', async () => {
    const data = await (await post({ body: 'hello' })).json();
    assert.equal('game' in data || 'free' in data, false);
  });
});
