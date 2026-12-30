import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { Script } from 'node:vm';
import { TIMES, WORDS, serveSignIn } from '../../lib/android/sign-in-page.js';

const FAST = { firstTick: 10, tick: 15, linger: 25, peek: 0 };

function request({ port, path, method = 'GET', host, language }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      // `agent: false`: a connection of its own
      { host: '127.0.0.1', port, path, method, agent: false, headers: { host: host ?? `127.0.0.1:${port}`, ...(language && { 'accept-language': language }) } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function startPage(signIn, opts = {}) {
  const ac = new AbortController();
  let resolveUrl;
  const urlReady = new Promise((r) => {
    resolveUrl = r;
  });
  const done = serveSignIn(signIn, {
    path: 'tok',
    times: FAST,
    ...opts,
    signal: ac.signal,
    onUrl: (u) => resolveUrl(new URL(u)),
  });
  return { urlReady, done, stop: () => ac.abort() };
}

function fakeSignIn(overrides = {}) {
  const s = {
    view: { step: 'starting' },
    steps: 0,
    peeks: 0,
    resumes: 0,
    rests: 0,
    show(step, more = {}) {
      this.view = { step, ...more };
      return this.view;
    },
    step() {
      this.steps += 1;
      return this.view;
    },
    peek() {
      this.peeks += 1;
      return null;
    },
    resume() {
      this.resumes += 1;
    },
    rest() {
      this.rests += 1;
    },
    ...overrides,
  };
  return s;
}

test('sign-in-page: default timing constants match production values', () => {
  assert.equal(TIMES.looking, 6000);
  assert.equal(TIMES.stopTablet, 5 * 60_000);
  assert.equal(TIMES.giveUp, 120_000);
  assert.equal(TIMES.linger, 15_000);
});

test('sign-in-page: wrong Host header and wrong path return 404; nothing steps before somebody looks', async () => {
  const signIn = fakeSignIn();
  const page = startPage(signIn);
  try {
    const url = await page.urlReady;
    const port = Number(url.port);

    // Wait past several ticks without requesting /state -> step() must not run
    await wait(60);
    assert.equal(signIn.steps, 0);
    assert.equal(signIn.peeks, 0);
    assert.equal(signIn.rests, 0);

    // Wrong Host header -> 404
    const badHost = await request({ port, path: '/tok/', host: `evil.example:${port}` });
    assert.equal(badHost.status, 404);
    const localhostHost = await request({ port, path: '/tok/state', host: `localhost:${port}` });
    assert.equal(localhostHost.status, 404);

    // Wrong paths -> 404
    assert.equal((await request({ port, path: '/wrong/state' })).status, 404);
    assert.equal((await request({ port, path: '/tok' })).status, 404);
    assert.equal((await request({ port, path: '/tok/unknown' })).status, 404);

    // Valid page HTML -> 200 (still does not count as looking until /state is fetched)
    const html = await request({ port, path: '/tok/' });
    assert.equal(html.status, 200);
    await wait(40);
    assert.equal(signIn.steps, 0);
  } finally {
    page.stop();
    await page.done;
  }
});

test('sign-in-page: speaks Chinese to a browser that asks for it first, and English to every other', async () => {
  assert.deepEqual(Object.keys(WORDS.zh), Object.keys(WORDS.en));
  const page = startPage(fakeSignIn());
  try {
    const port = Number((await page.urlReady).port);
    const asked = { 'zh-TW,zh;q=0.9,en;q=0.8': 'zh', 'zh-Hant-HK': 'zh', 'en-US,en;q=0.9,zh-TW;q=0.8': 'en', 'ja,zh;q=0.5': 'en', '': 'en' };
    for (const [language, expected] of Object.entries(asked)) {
      const html = (await request({ port, path: '/tok/', language })).body.toString('utf8');
      const { lang, title, steps } = WORDS[expected];
      for (const part of [`<html lang="${lang}">`, `<title>${title}</title>`, ...steps]) assert.ok(html.includes(part), `${language}: ${part}`);
      assert.doesNotMatch(html, /undefined/);
      new Script(html.match(/<script>(.*)<\/script>/s)[1]); // throws when it is no JavaScript
    }
  } finally {
    page.stop();
    await page.done;
  }
});

test('sign-in-page: state never exposes texts or picture; more accepts POST only', async () => {
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const signIn = fakeSignIn({
    view: { step: 'look', texts: ['654321', 'Jane Doe'], picture: pngBytes },
  });
  const page = startPage(signIn);
  try {
    const url = await page.urlReady;
    const port = Number(url.port);

    assert.equal((await request({ port, path: '/tok/picture?n=0' })).status, 404); // none yet
    const stateRes = await request({ port, path: '/tok/state' });
    assert.equal(stateRes.status, 200);
    const body = JSON.parse(stateRes.body.toString('utf8'));
    assert.equal(body.step, 'look');
    assert.equal('texts' in body, false);
    assert.equal('picture' in body, false);

    await wait(35);
    const picRes = await request({ port, path: '/tok/picture?n=1' });
    assert.equal(picRes.status, 200);
    assert.deepEqual(picRes.body, pngBytes);

    // The step may change between the page's two requests: the picture it was told about is still there
    signIn.show('new-code');
    await wait(35);
    assert.deepEqual((await request({ port, path: '/tok/picture?n=1' })).body, pngBytes);

    // more: GET is 404, POST is 204 and calls resume()
    const getMore = await request({ port, path: '/tok/more', method: 'GET' });
    assert.equal(getMore.status, 404);
    assert.equal(signIn.resumes, 0);

    const postMore = await request({ port, path: '/tok/more', method: 'POST' });
    assert.equal(postMore.status, 204);
    assert.equal(signIn.resumes, 1);
  } finally {
    page.stop();
    await page.done;
  }
});

test('sign-in-page: says where the code is in the picture, and counts a picture only when it changes', async () => {
  const area = { left: 1665, top: 890, side: 510, width: 3840, height: 2400 };
  const signIn = fakeSignIn({ view: { step: 'code', secondsLeft: 20, area, picture: Buffer.from('PNG 1') } });
  const page = startPage(signIn);
  const look = async (port) => {
    await request({ port, path: '/tok/state' });
    await wait(35);
    return JSON.parse((await request({ port, path: '/tok/state' })).body.toString('utf8'));
  };
  try {
    const port = Number((await page.urlReady).port);
    assert.deepEqual(await look(port), { step: 'code', secondsLeft: 20, area, n: 1 });
    signIn.view = { ...signIn.view, secondsLeft: 19, picture: Buffer.from('PNG 1') };
    assert.equal((await look(port)).n, 1);
    signIn.view = { ...signIn.view, secondsLeft: 30, picture: Buffer.from('PNG 2') };
    assert.equal((await look(port)).n, 2);
  } finally {
    page.stop();
    await page.done;
  }
});

test('sign-in-page: calls rest() once after five quiet minutes, not once per tick', async () => {
  let clock = 1_000_000;
  const signIn = fakeSignIn();
  const page = startPage(signIn, { now: () => clock });
  try {
    const url = await page.urlReady;
    const port = Number(url.port);

    // Look once -> steps while within looking window
    assert.equal((await request({ port, path: '/tok/state' })).status, 200);
    await wait(35);
    assert.ok(signIn.steps >= 1);
    assert.equal(signIn.rests, 0);

    // Quiet for more than 5 minutes -> rest() called exactly once across several ticks, and then nothing more
    clock += TIMES.stopTablet + 1000;
    const { steps, peeks } = signIn;
    await wait(80);
    assert.equal(signIn.rests, 1);
    assert.equal(signIn.steps, steps);
    assert.equal(signIn.peeks, peeks + 1);
  } finally {
    page.stop();
    await page.done;
  }
});

test('sign-in-page: a tablet that never answers is turned off all the same, and again until it is off', async () => {
  let clock = 1_000_000;
  const signIn = fakeSignIn({
    peek() {
      this.peeks += 1;
      throw new Error('the tablet did not answer');
    },
    rest() {
      this.rests += 1;
      if (this.rests < 3) throw new Error('the tablet did not turn off');
    },
  });
  const page = startPage(signIn, { now: () => clock });
  try {
    const port = Number((await page.urlReady).port);
    await request({ port, path: '/tok/state' });
    await wait(35);
    clock += TIMES.looking;
    await wait(60);
    assert.ok(signIn.peeks >= 2);
    assert.equal(signIn.rests, 0, 'it is still time to come back');

    clock += TIMES.stopTablet;
    await wait(150);
    assert.equal(signIn.rests, 3);
  } finally {
    page.stop();
    await page.done;
  }
});

test('sign-in-page: notices the sign-in after the page was closed, and outlives a tablet that does not answer', async () => {
  let clock = 3_000_000;
  const signIn = fakeSignIn({
    peek() {
      this.peeks += 1;
      clock += TIMES.giveUp;
      if (this.peeks < 3) throw new Error('the tablet did not answer');
      return this.show('signed-in');
    },
  });
  const page = startPage(signIn, { now: () => clock });
  try {
    const port = Number((await page.urlReady).port);
    await request({ port, path: '/tok/state' });
    await wait(35);
    assert.ok(signIn.steps >= 1);
    clock += TIMES.looking;
    assert.equal((await page.done).step, 'signed-in');
    assert.equal(signIn.peeks, 3);
    assert.equal(signIn.rests, 0);
  } finally {
    page.stop();
  }
});

test('sign-in-page: resolves after linger once signed-in and closes the server', async () => {
  const signIn = fakeSignIn({
    step() {
      this.steps += 1;
      return this.show('signed-in');
    },
  });
  const linger = 60;
  const page = startPage(signIn, { times: { ...FAST, linger } });
  try {
    const url = await page.urlReady;
    const port = Number(url.port);

    const startedAt = Date.now();
    await request({ port, path: '/tok/state' });
    const result = await page.done;
    const elapsed = Date.now() - startedAt;

    assert.equal(result.step, 'signed-in');
    assert.ok(elapsed >= linger - 10, `expected linger wait >= ${linger}ms, got ${elapsed}ms`);
  } finally {
    page.stop();
  }
});

test('sign-in-page: after a minute of failures it says so for a while, rejects with the error and closes the server', async () => {
  let clock = 2_000_000;
  const boom = new Error('adb disconnected');
  let failCalls = 0;
  const signIn = fakeSignIn({
    step() {
      failCalls += 1;
      if (failCalls >= 2) clock += TIMES.giveUp + 1000;
      throw boom;
    },
  });
  const page = startPage(signIn, {
    now: () => clock,
    times: { firstTick: 10, tick: 15, linger: 150, looking: 10 * 60_000, giveUp: TIMES.giveUp },
  });
  let ended = false;
  const ending = assert.rejects(page.done, (err) => err === boom).finally(() => {
    ended = true;
  });
  try {
    const url = await page.urlReady;
    const port = Number(url.port);
    await request({ port, path: '/tok/state' });
    await wait(75);
    assert.equal(JSON.parse((await request({ port, path: '/tok/state' })).body.toString('utf8')).step, 'problem');
    assert.equal(ended, false, 'the page stays up to say it');
    assert.equal(failCalls, 2, 'the tablet is left alone');

    await ending;
    await assert.rejects(request({ port, path: '/tok/state' }), { code: 'ECONNREFUSED' });
  } finally {
    page.stop();
  }
});
