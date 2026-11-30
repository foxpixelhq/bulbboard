// scrub() replaces secrets in text an agent wrote, before it is written to disk (findings, guardrails, task
// notes). Every sample secret here is built at run time from fragments, so no secret scanner flags this
// file, and none of them is a real credential.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Redactions, redactionMarker, scrub } from '../src/scrub.ts';

const j = (...parts: string[]) => parts.join('');
const alnum = (n: number, seed = 'aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY') => seed.repeat(Math.ceil(n / seed.length)).slice(0, n);

/** Scrubs `text` and checks that it hit `type` once and left `keep` in place. */
function hits(text: string, type: string, keep: string[] = []): string {
  const out = scrub(text);
  assert.equal(out.hits[type], 1, `one ${type} hit in: ${text}\n→ ${out.text}`);
  assert.ok(out.text.includes(redactionMarker(type)), `marker in ${out.text}`);
  for (const k of keep) assert.ok(out.text.includes(k), `${k} kept in ${out.text}`);
  return out.text;
}

/** Scrubs `text` and checks nothing changed. */
function untouched(text: string): void {
  const out = scrub(text);
  assert.equal(out.text, text);
  assert.deepEqual(out.hits, {});
}

describe('scrub: each pattern hits', () => {
  it('a private key block, whole or cut off after some body lines', () => {
    const begin = j('-----BEGIN', ' RSA PRIV', 'ATE KEY-----');
    const end = j('-----END', ' RSA PRIV', 'ATE KEY-----');
    const body = `${alnum(64)}\n${alnum(64, 'Zz9Yy8Xx7Ww6')}`;
    const whole = hits(`before\n${begin}\n${body}\n${end}\nafter`, 'private-key', ['before', 'after']);
    assert.ok(!whole.includes(alnum(64)), 'no body line is left');
    assert.ok(!whole.includes(end) && !whole.includes('PRIVATE KEY'), 'the end line goes with the block');
    const cut = hits(`head of a key file:\n${begin}\n${body}\n`, 'private-key', ['head of a key file:']);
    assert.ok(!cut.includes(alnum(64)));
    const openssh = j('-----BEGIN', ' OPENSSH PRIV', 'ATE KEY-----');
    hits(`${openssh}\n${alnum(70)}\n${j('-----END', ' OPENSSH PRIV', 'ATE KEY-----')}`, 'private-key');
  });

  it('a bearer token', () => {
    const out = hits(`curl -H "Authorization: Bearer ${alnum(30)}" https://api.example.com`, 'bearer-token', ['https://api.example.com']);
    assert.ok(!out.includes(alnum(30)));
  });

  it('an sk- API key', () => {
    hits(`key is ${j('s', 'k-')}${alnum(32)} ok`, 'api-key', ['key is ', ' ok']);
  });

  it('a Stripe secret key and a restricted key', () => {
    hits(`STRIPE=${j('s', 'k_live_')}${alnum(24)}`, 'stripe-key');
    hits(`use ${j('r', 'k_live_')}${alnum(24)} here`, 'stripe-key', ['use ', ' here']);
  });

  it('a GitHub token of each prefix and a fine-grained token', () => {
    for (const prefix of ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_']) hits(`token ${j('g', prefix.slice(1))}${alnum(36)} end`, 'github-token', ['token ', ' end']);
    hits(`${j('github', '_pat_')}${alnum(40)}`, 'github-token');
  });

  it('an AWS access key id, long-lived and temporary', () => {
    const tail = 'ABCDEFGH12345678';
    hits(`id ${j('AK', 'IA')}${tail}, next`, 'aws-key', ['id ', ', next']);
    hits(`id ${j('AS', 'IA')}${tail}.`, 'aws-key');
  });

  it('a Google API key in both shapes, a Google OAuth refresh token and a Meta token', () => {
    hits(`k=${j('AI', 'za')}${alnum(35, 'Sy-_abcDEFghiJKL')}`, 'google-api-key');
    hits(`k=${j('A', 'Q.', 'Ab')}${alnum(48)}`, 'google-api-key');
    hits(`refresh ${j('1', '//')}${alnum(40)}`, 'google-oauth');
    hits(`graph ${j('EA', 'A')}${alnum(40)}`, 'meta-token');
  });

  it('a Telegram bot token, in the issued shape and in the documented shape', () => {
    hits(`bot ${j('123456789', ':', 'A', 'A')}${alnum(34)}`, 'telegram-token', ['bot ']);
    hits(`bot ${j('123456', ':', 'ABC-DEF1234ghIkl-zyx57W2v1u123ew11')}`, 'telegram-token');
  });

  it('a Slack token of each kind', () => {
    hits(`bot ${j('xo', 'xb-')}1234567890-${alnum(20)}`, 'slack-token');
    hits(`app ${j('xa', 'pp-')}1-A0123456789-${alnum(20)}`, 'slack-token');
  });

  it('a JWT, and a base64 JSON blob with no dots', () => {
    const seg = (seed: string) => alnum(24, seed);
    hits(`jwt ${j('ey', 'J')}${seg('hbGciOiJIUzI1NiJ9')}.${j('ey', 'J')}${seg('zdWIiOiIxMjM0NTY3ODkw')}.${seg('SflKxwRJSMeKKF2QT4fw')} end`, 'jwt', ['jwt ', ' end']);
    hits(`tunnel install ${j('ey', 'J')}${alnum(60)}==`, 'base64-json-token', ['tunnel install ']);
  });

  it('a password in a URL: the credentials go, the host and path stay', () => {
    const out = hits(`postgres://admin:${alnum(12)}@db.example.com:5432/app`, 'url-credentials', ['@db.example.com:5432/app', 'postgres://']);
    assert.ok(!out.includes(alnum(12)) && !out.includes('admin'));
  });

  it('an auth header, a password pair in code or JSON, and a bare token key', () => {
    hits(`X-Api-Key: ${alnum(20)}`, 'auth-header', ['X-Api-Key']);
    hits(`password=${alnum(14)}`, 'auth-header', ['password=']);
    hits(`{"password": "${alnum(14)}", "user": "ada"}`, 'auth-header', ['"user": "ada"']);
    hits(`db_password: ${alnum(12)}`, 'auth-header');
    hits(`{"token":"${alnum(40)}"}`, 'auth-header', ['{"']);
    // The snake_case forms of JSON from OAuth, Python and YAML, in lower case.
    hits(`{"access_token": "${alnum(30)}", "expires_in": 3600}`, 'auth-header', ['"expires_in": 3600']);
    hits(`refresh_token=${alnum(24)}`, 'auth-header', ['refresh_token=']);
    hits(`api_key = "${alnum(20)}"`, 'auth-header', ['api_key = "']);
    hits(`client_secret: ${alnum(20)}`, 'auth-header', ['client_secret: ']);
    hits(`secret_key: ${alnum(20)}`, 'auth-header');
    hits(`app_secret=${alnum(20)}`, 'auth-header');
  });

  it('a provider env var and a generic *_KEY / *_TOKEN / *_SECRET / *_PASSWORD assignment', () => {
    hits(`export ${j('OPENAI_API', '_KEY')}=${alnum(20)}`, 'env-secret', ['export ', 'OPENAI_API_KEY=']);
    hits(`${j('GITHUB', '_TOKEN')}="${alnum(20)}" npm test`, 'env-secret', [' npm test']);
    // A provider's name in lower case is caught by the provider rule alone: the generic one is uppercase only.
    hits(`anthropic_api_key=${alnum(20)}`, 'env-secret', ['anthropic_api_key=']);
    hits(`DATABASE_PASSWORD=${alnum(6)}`, 'env-secret');
    hits(`SESSION_SECRET: ${alnum(16)}`, 'env-secret');
    hits(`LITESTREAM_ACCESS_KEY_ID=${alnum(20)}`, 'env-secret');
    hits(`APP_PEPPER=${alnum(16)}`, 'env-secret');
  });

  it('counts each hit by type', () => {
    const out = scrub(`${j('gh', 'p_')}${alnum(36)} and ${j('gh', 'o_')}${alnum(36)} and ${j('s', 'k-')}${alnum(32)}`);
    assert.deepEqual(out.hits, { 'github-token': 2, 'api-key': 1 });
  });
});

describe('scrub: what stays as it is', () => {
  it('a variable named password, token or key with no value, or with code for a value', () => {
    for (const code of [
      'const password = ""',
      'password: string;',
      'if (!password) throw new Error("no password")',
      'const { password } = req.body',
      'password=',
      'let password',
      'passwordHash: string',
      'password = getPassword(user)',
      'password = user.password',
      'password: validatedPassword',
      'password_field = request.form["password"]',
      'the token is checked first',
      'token: string',
      'const apiKey = process.env.OPENAI_KEY',
      'API_KEY=process.env.API_KEY',
      'DATABASE_PASSWORD=$DATABASE_PASSWORD',
      'DATABASE_PASSWORD=${DB_PASSWORD}',
      'GITHUB_TOKEN=<your token>',
      'SECRET_KEY=xxxxxxxx',
      'max_token = 100',
      'access_token: string',
      'api_key = os.environ["API_KEY"]',
      'api_key = settings.API_KEY',
      'api_key = get_api_key()',
      'api_key = userApiKey',
      'refresh_token = response.refresh_token',
      'client_secret: Optional[str] = None',
      'session_key: str',
    ]) untouched(code);
  });

  it('ordinary words and text that only look like a key', () => {
    for (const text of [
      'task-management-system-for-teams',
      'the disk-usage-report-generator',
      'ASIAPACIFICREGION and ASIAEAST1CLUSTER',
      'AKIA is a prefix',
      'AQ.A heading and AQ. abbreviations',
      'a bearer token must be rotated',
      'Bearer of bad news',
      'see https://example.com:8080/path and http://localhost:3000/@user',
      'Idempotency-Key: abc12345678 and Continuation-Token: abc12345678',
      'Access-Control-Allow-Credentials: true',
      'eyJ short',
      'time 12:30:45 and ratio 3:4 and 10.0.0.1:8080',
      'sha 0123456789abcdef0123456789abcdef01234567',
      'a sentence that names -----BEGIN PRIVATE KEY----- but has no key body',
      'ghp_ prefix, gho_x and github_pat_ alone',
      'skill-based-routing-for-everyone and sk-short',
      'the ~/.ssh and ~/.aws folders hold keys',
    ]) untouched(text);
  });

  it('plain text without a secret is returned as the very same string', () => {
    const text = 'A finding about src/review.ts:12: the brief is read twice.\nSecond line, with a path /Users/me/x.';
    assert.equal(scrub(text).text, text);
  });

  it('keeps what is around a hit, line breaks included', () => {
    const out = scrub(`line one\n${j('gh', 'p_')}${alnum(36)}\nline three\n`);
    assert.equal(out.text, `line one\n${redactionMarker('github-token')}\nline three\n`);
  });
});

describe('scrub: hostile text does not make it slow', () => {
  // Each of these took minutes, or never ended, before the quantifiers were bounded: a backtracking engine
  // goes quadratic on a long word, a chain of scheme-like words or a pile of key headers.
  it('scrubs 300 KB of one word, a hyphen chain, scheme-like words and key headers in well under a second each', () => {
    const begin = j('-----BEGIN', ' PRIVATE KEY-----');
    const texts = [
      'a'.repeat(300_000),
      'a-'.repeat(150_000),
      'ab_'.repeat(100_000),
      'http://a:b'.repeat(30_000),
      `${begin}\n`.repeat(5_000),
      j('ey', 'J').repeat(100_000),
    ];
    for (const text of texts) {
      const start = performance.now();
      scrub(text);
      const ms = performance.now() - start;
      assert.ok(ms < 3000, `${ms.toFixed(0)} ms for ${text.slice(0, 20)}…`);
    }
  });
});

describe('scrub: the marker', () => {
  it('is typed and in square brackets, and scrubbing it again changes nothing', () => {
    assert.equal(redactionMarker('github-token'), '[redacted:github-token]');
    const once = scrub(`${j('gh', 'p_')}${alnum(36)}`).text;
    assert.deepEqual(scrub(once), { text: once, hits: {} });
  });
});

describe('Redactions: the ledger kept on disk', () => {
  it('counts what was removed, by place and type, newest first, and keeps the last few', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'sb-redactions-'));
    try {
      const file = path.join(dir, 'redactions.json');
      let now = 1_000;
      const ledger = await Redactions.load(file, { now: () => now });
      const onDisk = async () => {
        await ledger.saved();
        return JSON.parse(await readFile(file, 'utf8')) as { total: number; recent: Array<{ at: number; where: string; hits: Record<string, number> }> };
      };
      ledger.record('a task note', {});
      await ledger.saved();
      await assert.rejects(readFile(file, 'utf8'), 'nothing removed, nothing recorded');
      ledger.record('a task note', { 'github-token': 1 });
      now = 2_000;
      ledger.record('finding f1.json', { 'api-key': 2, jwt: 1 });
      assert.deepEqual(await onDisk(), {
        total: 4,
        recent: [
          { at: 2_000, where: 'finding f1.json', hits: { 'api-key': 2, jwt: 1 } },
          { at: 1_000, where: 'a task note', hits: { 'github-token': 1 } },
        ],
      });
      for (let i = 0; i < 30; i++) ledger.record(`guardrail ${i}`, { jwt: 1 });
      const full = await onDisk();
      assert.equal(full.recent.length, 20);
      assert.equal(full.total, 34);
      const again = await Redactions.load(file);
      again.record('a task note', { jwt: 1 });
      await again.saved();
      assert.equal(JSON.parse(await readFile(file, 'utf8')).total, 35, 'the total comes back after a restart');
      assert.ok(!(await readFile(file, 'utf8')).includes(alnum(20)), 'the file holds counts and places, never text');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
