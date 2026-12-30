// Exercise the actual Go-embedded QR UI without starting a server or contacting a peer.
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { test, before, after } = require('node:test');
const { chromium } = require('playwright');

const dist = process.env.JEND_WEB_DIST || path.resolve(__dirname, '../../internal/web/dist');
let browser;
before(async () => {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
});
after(async () => browser?.close());

async function qrPage(t, host, mode, handler, mobile = false) {
  const base = `http://${host}:8888/${mode}/fixture/`;
  const context = await browser.newContext({
    offline: true, serviceWorkers: 'block',
    ...(mobile && { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }),
  });
  const problems = [];
  t.after(async () => {
    await context.close();
    assert.deepEqual(problems, []);
  });
  await context.routeWebSocket('**/*', socket => {
    problems.push('unexpected WebSocket');
    return socket.close();
  });
  await context.addInitScript(() => {
    window.RTCPeerConnection = class {
      constructor() { throw new Error('unexpected WebRTC on a direct QR route'); }
    };
  });
  await context.route('**/*', async route => {
    const req = route.request();
    const url = req.url();
    try {
      assert.ok(url.startsWith(base), `unexpected origin or token: ${url}`);
      const resource = url.slice(base.length);
      if (resource === 'logo-arrow.png' || /^assets\/FullLogo(Light|Dark)-[\w-]+\.png$/.test(resource)) {
        assert.equal(req.method(), 'GET');
        return await route.fulfill({ path: path.join(dist, resource) });
      }
      if (resource === '' || /^assets\/[\w.-]+\.(js|css|woff2)$/.test(resource)) {
        return await route.fulfill({ path: path.join(dist, resource || 'index.html') });
      }
      return await handler(route, req, `${req.method()} ${resource}`);
    } catch (error) {
      problems.push(error);
      await route.abort();
    }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => problems.push(error));
  await page.goto(base);
  return page;
}

const routes = [
  ['LAN IPv4', '192.168.1.42', true],
  ['LAN IPv6', '[fd12:3456::42]', false],
  ['tailnet IPv4', '100.101.102.103', false],
  ['tailnet IPv6', '[fd7a:115c:a1e0::42]', true],
];

for (const [label, host, mobile] of routes) {
  test(`${label} ${mobile ? 'touch' : 'desktop'}: accept, interruption, retry and exact bytes`, async t => {
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 17);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
    const name = 'Résumé 42.zip';
    let attempts = 0;
    const page = await qrPage(t, host, 'd', (route, req, action) => {
      if (action === 'GET info') return route.fulfill({ json: { name, size: bytes.length, type: 'file' } });
      assert.equal(action, 'GET download');
      if (++attempts === 1) {
        if (!mobile) return route.abort('connectionreset');
        return route.fulfill({ body: 'partial', headers: { 'x-fixture-cut': '1' } });
      }
      return route.fulfill({ body: bytes, contentType: 'application/octet-stream' });
    }, mobile);
    const downloads = [];
    page.on('download', d => downloads.push(d));
    await page.getByText(name, { exact: true }).waitFor();
    const logo = page.getByRole('img', { name: 'JEND', exact: true });
    assert.ok(await logo.evaluate(async el => {
      await el.decode();
      return el.naturalWidth > 0 && el.src.startsWith(location.href + 'assets/FullLogoLight-');
    }));
    // On touch layouts break the stream after a chunk. A retry must start empty.
    if (mobile) await page.evaluate(() => {
      const fetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await fetch(...args);
        if (!response.headers.has('x-fixture-cut')) return response;
        let sent = false;
        return new Response(new ReadableStream({
          pull(controller) {
            if (sent) return controller.error(new Error('fixture interrupted'));
            controller.enqueue(new Uint8Array([0xde, 0xad]));
            sent = true;
          },
        }), { headers: { 'content-length': '20' } });
      };
    });
    assert.equal(attempts, 0, 'must wait for user acceptance');
    const accept = page.getByRole('button', { name: /save file/i });
    await accept.click();
    await page.getByRole('alert').filter({ hasText: /download interrupted/i }).waitFor();
    assert.equal(downloads.length, 0);
    const [download] = await Promise.all([page.waitForEvent('download'), accept.click()]);
    await page.getByText(/received from/i).waitFor();
    assert.equal(download.suggestedFilename(), name);
    const saved = await readFile(await download.path());
    assert.ok(saved.equals(bytes), 'retry saved incorrect bytes');
    assert.equal(attempts, 2);
    assert.equal(downloads.length, 1);
    const [again] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', { name: 'Save again' }).click(),
    ]);
    assert.deepEqual(await readFile(await again.path()), bytes);
    assert.equal(attempts, 2, 'a second save should not consume a second download');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  });
}

test('unreachable sender shows an error and never starts a download', async t => {
  const page = await qrPage(t, '100.101.102.104', 'd', (route, req, action) => {
    assert.equal(action, 'GET info');
    return route.abort('addressunreachable');
  });
  await page.getByText(/can’t reach the computer/i).waitFor();
  assert.equal(await page.getByRole('button', { name: /save file/i }).count(), 0);
});

test('touch upload preserves two files, handles refusal, then sends text independently', async t => {
  const files = [
    { name: '旅行 01.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([0, 255, 17]) },
    { name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) },
  ];
  const text = 'café — こんにちは\nline two';
  let attempts = 0;
  let texts = 0;
  const page = await qrPage(t, '192.168.1.43', 'u', async (route, req, action) => {
    if (action === 'GET info') return route.fulfill({ json: { target: 'Fixture laptop' } });
    if (action === 'POST upload-text') {
      texts++;
      assert.deepEqual(req.postDataJSON(), { text });
      if (texts === 1) return route.fulfill({ status: 403, body: 'Receiver declined text' });
      return route.fulfill({ json: { ok: true } });
    }
    assert.equal(action, 'POST upload');
    const form = await new Response(req.postDataBuffer(), { headers: req.headers() }).formData();
    const received = form.getAll('files');
    assert.equal(received.length, files.length);
    for (const [i, file] of received.entries()) {
      assert.equal(file.name, files[i].name);
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), files[i].buffer);
    }
    if (++attempts === 1) return route.fulfill({ status: 403, json: { error: 'Declined by recipient' } });
    return route.fulfill({ json: { ok: true, files: files.map(f => f.name), total_uploads: 2 } });
  }, true);
  const choose = page.locator('input[type=file]:not([accept])[multiple]');
  const submit = page.getByRole('button', { name: /send 2 files/i });
  await page.getByRole('heading', { name: 'Send to Fixture laptop' }).waitFor();
  await choose.setInputFiles(files[0]);
  await choose.setInputFiles({ name: 'remove-me', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await page.getByRole('button', { name: 'Remove remove-me' }).click();
  await choose.setInputFiles(files[1]);
  await page.getByText(files[0].name, { exact: true }).waitFor();
  assert.equal(attempts, 0);
  await submit.click();
  await page.getByText('Declined by recipient', { exact: true }).waitFor();
  await page.getByText(files[1].name, { exact: true }).waitFor();
  await submit.click();
  await page.getByRole('button', { name: /send another/i }).click();
  await page.getByRole('button', { name: 'Text', exact: true }).click();
  await page.getByRole('textbox').fill(text);
  await page.getByRole('button', { name: /send text/i }).click();
  await page.getByRole('alert').filter({ hasText: /declined the text/i }).waitFor();
  assert.equal(await page.getByRole('textbox').inputValue(), text);
  await page.getByRole('button', { name: /send text/i }).click();
  await page.getByText('Sent to Fixture laptop', { exact: true }).waitFor();
  assert.equal(attempts, 2);
  assert.equal(texts, 2);
});

test('exhausted QR download requests a fresh code and stops offering a dead action', async t => {
  const page = await qrPage(t, '192.168.1.42', 'd', (route, req, action) => {
    if (action === 'GET info') return route.fulfill({ json: { name: 'note.txt', size: 3, type: 'text' } });
    assert.equal(action, 'GET download');
    return route.fulfill({ status: 410, body: 'Download limit reached' });
  }, true);
  const save = page.getByRole('button', { name: 'Save text' });
  await save.click();
  await page.getByRole('alert').filter({ hasText: /expired/i }).waitFor();
  assert.equal(await save.count(), 0);
});
