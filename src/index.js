const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const enc = new TextEncoder();
const now = () => Math.floor(Date.now() / 1000);

const hex = b =>
  [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');

const sha = async s =>
  hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

function base32Bytes(secret) {
  let value = 0, bits = 0;
  const out = [];

  for (const c of secret.replace(/[\s=]/g, '').toUpperCase()) {
    const n = B32.indexOf(c);
    if (n < 0) throw new Error('Invalid TOTP secret');

    value = (value << 5) | n;
    bits += 5;

    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 255);
    }
  }

  return new Uint8Array(out);
}

export async function totp(secret, step) {
  const key = await crypto.subtle.importKey(
    'raw',
    base32Bytes(secret),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );

  const msg = new DataView(new ArrayBuffer(8));
  msg.setUint32(4, step);

  const h = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, msg.buffer)
  );

  const offset = h[19] & 15;
  const n = (
    ((h[offset] & 127) << 24) |
    (h[offset + 1] << 16) |
    (h[offset + 2] << 8) |
    h[offset + 3]
  ) % 1000000;

  return String(n).padStart(6, '0');
}

const json = (data, status = 200, headers = {}) =>
  Response.json(data, {
    status,
    headers: { 'cache-control': 'no-store', ...headers }
  });

const cookie = (value, age) =>
  `__Host-s=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;

const token = request =>
  (request.headers.get('cookie') || '')
    .match(/(?:^|; )__Host-s=([a-f0-9]{64})/)?.[1];

async function authed(request, env) {
  const t = token(request);

  return !!t && !!await env.DB.prepare(
    'SELECT 1 FROM sessions WHERE token_hash=? AND expires>?'
  ).bind(await sha(t), now()).first();
}

async function login(request, env) {
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  const since = now() - 900;

  await env.DB.prepare(
    'DELETE FROM login_attempts WHERE at<?'
  ).bind(since).run();

  const count = await env.DB.prepare(
    'SELECT COUNT(*) total, COALESCE(SUM(ip=?),0) mine FROM login_attempts'
  ).bind(ip).first();

  if (count.mine >= 5 || count.total >= 30) {
    return json({ error: 'Too many attempts. Wait 15 minutes.' }, 429);
  }

  await env.DB.prepare(
    'INSERT INTO login_attempts VALUES(?,?)'
  ).bind(ip, now()).run();

  const { phone, code } = await request.json().catch(() => ({}));
  const step = Math.floor(now() / 30);

  let match = 0;

  if (env.TOTP_SECRET && phone === env.ADMIN_PHONE) {
    for (const s of [step - 1, step, step + 1]) {
      if (await totp(env.TOTP_SECRET, s) === code) match = s;
    }
  }

  const used = match && await env.DB.prepare(
    'UPDATE totp_state SET last_step=? WHERE id=1 AND last_step<?'
  ).bind(match, match).run();

  if (!used?.meta?.changes) {
    return json({ error: 'Login failed' }, 401);
  }

  const session = hex(crypto.getRandomValues(new Uint8Array(32)));

  await env.DB.prepare('DELETE FROM sessions').run();

  await env.DB.prepare(
    'INSERT INTO sessions VALUES(?,?)'
  ).bind(await sha(session), now() + 28800).run();

  return json(
    { ok: true },
    200,
    { 'set-cookie': cookie(session, 28800) }
  );
}

const slug = text =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const esc = text =>
  String(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

const wa = name =>
  'https://wa.me/919831102291?text=' +
  encodeURIComponent(`Hello Asirbad Creation, I am interested in ordering ${name}. Please provide more details.`);

const card = product => `
<div class="card">
  <img src="${esc(product.image)}" alt="${esc(product.name)}">
  <div class="card-content">
    <h3>${esc(product.name)}</h3>
    <div class="price">${esc(product.price)}</div>
    ${product.description ? `<p>${esc(product.description)}</p>` : ''}
    <a href="${esc(wa(product.name))}" class="btn">Order</a>
  </div>
</div>`;

// GitHub image storage: public/uploads/
function toBase64(bytes) {
  let binary = '';

  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }

  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(value.replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
}

function githubHeaders(env) {
  return {
    'Authorization': `Bearer ${env.GITHUB_MEDIA_TOKEN}`,
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Asirbad-Creation-CMS'
  };
}

function githubFileURL(env, key) {
  const parts = String(env.GITHUB_REPO || '').split('/');

  if (
    parts.length !== 2 ||
    !parts[0] ||
    !parts[1] ||
    !/^[a-zA-Z0-9._-]+$/.test(parts[0]) ||
    !/^[a-zA-Z0-9._-]+$/.test(parts[1])
  ) {
    throw new Error('Invalid GITHUB_REPO configuration');
  }

  if (!/^[a-f0-9-]+\.(jpeg|png|webp)$/.test(key)) {
    throw new Error('Invalid image name');
  }

  return `https://api.github.com/repos/${parts[0]}/${parts[1]}/contents/public/uploads/${key}`;
}

async function uploadImage(request, env) {
  if (!env.GITHUB_MEDIA_TOKEN) {
    return json({ error: 'GitHub upload token is not configured' }, 500);
  }

  const length = Number(request.headers.get('content-length') || 0);

  // GitHub Contents API is intended for files under 1 MB.
  if (length > 900 * 1024) {
    return json({ error: 'Image must be under 900 KB' }, 413);
  }

  const buffer = await request.arrayBuffer();

  if (!buffer.byteLength || buffer.byteLength > 900 * 1024) {
    return json({ error: 'Image must be under 900 KB' }, 413);
  }

  const bytes = new Uint8Array(buffer);

  const isJpeg =
    bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

  const isPng =
    bytes.length >= 8 &&
    [137, 80, 78, 71, 13, 10, 26, 10]
      .every((v, i) => bytes[i] === v);

  const isWebp =
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';

  const ext = isJpeg ? 'jpeg' : isPng ? 'png' : isWebp ? 'webp' : null;

  if (!ext) {
    return json({ error: 'Use a JPG, PNG or WebP image' }, 415);
  }

  const key = crypto.randomUUID() + '.' + ext;

  let endpoint;

  try {
    endpoint = githubFileURL(env, key);
  } catch {
    return json({ error: 'Invalid GitHub repository configuration' }, 500);
  }

  const response = await fetch(endpoint, {
    method: 'PUT',
    headers: {
      ...githubHeaders(env),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      message: `Upload product image ${key}`,
      branch: env.GITHUB_BRANCH || 'main',
      content: toBase64(bytes)
    })
  });

  if (!response.ok) {
    console.error('GitHub image upload failed:', response.status);
    return json({ error: 'GitHub could not save the image' }, 502);
  }

  return json({ url: `/media/${key}` });
}

async function getImage(key, env) {
  if (!env.GITHUB_MEDIA_TOKEN) {
    return new Response('Image storage unavailable', { status: 500 });
  }

  let endpoint;

  try {
    endpoint = githubFileURL(env, key);
  } catch {
    return new Response('Not found', { status: 404 });
  }

  const response = await fetch(
    endpoint + `?ref=${encodeURIComponent(env.GITHUB_BRANCH || 'main')}`,
    { headers: githubHeaders(env) }
  );

  if (!response.ok) {
    return new Response('Not found', { status: 404 });
  }

  const file = await response.json();

  if (!file.content || file.encoding !== 'base64') {
    return new Response('Image unavailable', { status: 502 });
  }

  const bytes = fromBase64(file.content);

  const ext = key.split('.').pop();
  const mime = {
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp'
  }[ext];

  return new Response(bytes, {
    headers: {
      'Content-Type': mime,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=300'
    }
  });
}

async function api(request, env, url) {
  const path = url.pathname;

  if (path === '/api/login' && request.method === 'POST') {
    if (
      request.headers.get('origin') !== url.origin ||
      !request.headers.get('content-type')?.startsWith('application/json')
    ) {
      return json({ error: 'Forbidden' }, 403);
    }

    return login(request, env);
  }

  if (request.method !== 'GET') {
    const expectedType = path === '/api/upload'
      ? 'image/'
      : 'application/json';

    if (
      request.headers.get('origin') !== url.origin ||
      !request.headers.get('content-type')?.startsWith(expectedType)
    ) {
      return json({ error: 'Forbidden' }, 403);
    }
  }

  if (!await authed(request, env)) {
    return json({ error: 'Unauthorised' }, 401);
  }

  if (path === '/api/logout' && request.method === 'POST') {
    await env.DB.prepare('DELETE FROM sessions').run();

    return json(
      { ok: true },
      200,
      { 'set-cookie': cookie('', 0) }
    );
  }

  if (path === '/api/upload' && request.method === 'POST') {
    return uploadImage(request, env);
  }

  // Handle homepage API before product route matching.
  if (path === '/api/home') {
    if (request.method === 'PUT') {
      const body = await request.json().catch(() => ({}));

      await env.DB.prepare(
        'UPDATE home SET heading=?,intro=? WHERE id=1'
      ).bind(
        String(body.heading || '').slice(0, 100),
        String(body.intro || '').slice(0, 500)
      ).run();
    } else if (request.method !== 'GET') {
      return json({ error: 'Method not allowed' }, 405);
    }

    return json(
      await env.DB.prepare(
        'SELECT heading,intro FROM home WHERE id=1'
      ).first()
    );
  }

  const productMatch = path.match(/^\/api\/products(?:\/(\d+))?$/);

  if (!productMatch) {
    return json({ error: 'Not found' }, 404);
  }

  const id = productMatch[1] || null;

  if (request.method === 'GET') {
    const result = await env.DB.prepare(
      'SELECT * FROM products ORDER BY position,id'
    ).all();

    return json(result.results);
  }

  if (request.method === 'DELETE' && id) {
    await env.DB.prepare(
      'DELETE FROM products WHERE id=?'
    ).bind(id).run();

    return json({ ok: true });
  }

  const body = await request.json().catch(() => null);
  const clean = (value, max) =>
    String(value ?? '').trim().slice(0, max);

  if (
    !body ||
    !clean(body.name, 100) ||
    !slug(clean(body.name, 100)) ||
    (
      body.image &&
      !/^(https:\/\/[^\s"<>]+|\/media\/[\w.-]+)$/.test(body.image)
    )
  ) {
    return json(
      { error: 'Name required; image must be an https link or uploaded image' },
      400
    );
  }

  const values = [
    slug(clean(body.name, 100)),
    clean(body.name, 100),
    clean(body.price, 50),
    clean(body.description, 2000),
    clean(body.image, 500),
    Number(body.position) | 0,
    body.published ? 1 : 0
  ];

  try {
    if (request.method === 'POST' && !id) {
      await env.DB.prepare(
        `INSERT INTO products
        (slug,name,price,description,image,position,published)
        VALUES(?,?,?,?,?,?,?)`
      ).bind(...values).run();
    } else if (request.method === 'PUT' && id) {
      await env.DB.prepare(
        `UPDATE products
        SET slug=?,name=?,price=?,description=?,image=?,
        position=?,published=?,updated_at=CURRENT_TIMESTAMP
        WHERE id=?`
      ).bind(...values, id).run();
    } else {
      return json({ error: 'Method not allowed' }, 405);
    }
  } catch (error) {
    console.error('Product database operation failed:', error);
    return json({ error: 'Could not save product. Check for duplicate names.' }, 409);
  }

  return json({ ok: true });
}

const SITE = 'https://asirbadcreation.in';

async function page(env, url) {
  let path = url.pathname === '/' ? '/index.html' : url.pathname;

  if (path === '/admin') path = '/admin.html';

  if (path.startsWith('/media/')) {
    return getImage(path.slice(7), env);
  }

  const published = async () =>
    (await env.DB.prepare(
      'SELECT * FROM products WHERE published=1 ORDER BY position,id'
    ).all()).results;

  if (path === '/sitemap.xml') {
    const urls = [
      '/',
      '/products.html',
      ...(await published()).map(p => '/product.html?p=' + p.slug)
    ];

    return new Response(
      `<?xml version="1.0" encoding="UTF-8"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      ${urls.map(x => `<url><loc>${SITE + x}</loc></url>`).join('')}
      </urlset>`,
      { headers: { 'Content-Type': 'application/xml' } }
    );
  }

  if (path === '/robots.txt') {
    return new Response(
      `User-agent: *\nDisallow: /admin\nSitemap: ${SITE}/sitemap.xml\n`
    );
  }

  const asset = await env.ASSETS.fetch(
    new Request(url.origin + path)
  );

  if (
    !['/index.html', '/products.html', '/product.html'].includes(path) ||
    !asset.ok
  ) {
    return asset;
  }

  let title = 'Printing & ID Cards in Dum Dum, Kolkata | Asirbad Creation';
  let desc = 'ID cards, lanyards, visiting cards and custom printing from Asirbad Creation, Dum Dum, Kolkata. Order on WhatsApp.';
  let canonical = path === '/index.html' ? '/' : path;
  let status = 200;
  let list;

  if (path === '/products.html') {
    title = 'Printing Products & Prices | Asirbad Creation, Kolkata';
    list = await published();
  }

  if (path === '/product.html') {
    const product = (await published()).find(
      p => p.slug === url.searchParams.get('p')
    );

    if (product) {
      title = `${product.name} | Asirbad Creation, Kolkata`;
      desc = `${product.name}, ${product.price}. ${
        product.description ||
        'Order on WhatsApp from Asirbad Creation, Dum Dum, Kolkata.'
      }`.slice(0, 160);

      canonical += '?p=' + product.slug;
    } else {
      status = 404;
    }
  }

  const business = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    name: 'Asirbad Creation',
    url: SITE,
    telephone: '+919831102291',
    address: {
      '@type': 'PostalAddress',
      addressLocality: 'Dum Dum, Kolkata',
      addressCountry: 'IN'
    }
  });

  let rewriter = new HTMLRewriter()
    .on('title', {
      element: element => element.setInnerContent(title)
    })
    .on(
      'link[href="upgrade.css"],script[src="upgrade.js"],meta[name="description"],link[rel="canonical"]',
      { element: element => element.remove() }
    )
    .on('head', {
      element: element => {
        element.append(
          `<meta name="description" content="${esc(desc)}">
          <link rel="canonical" href="${SITE + canonical}">
          <meta property="og:title" content="${esc(title)}">
          <meta property="og:description" content="${esc(desc)}">
          <meta property="og:image" content="${SITE}/template.png">
          <link rel="stylesheet" href="upgrade.css">
          <script type="application/ld+json">${business}</script>`,
          { html: true }
        );
      }
    })
    .on('body', {
      element: element =>
        element.append('<script src="upgrade.js"></script>', { html: true })
    });

  if (list) {
    rewriter = rewriter.on('div.products', {
      element: element =>
        element.setInnerContent(list.map(card).join(''), { html: true })
    });
  }

  if (path === '/index.html') {
    const home = await env.DB.prepare(
      'SELECT heading,intro FROM home WHERE id=1'
    ).first();

    if (home?.heading) {
      rewriter = rewriter.on('.hero-content h1', {
        element: element => element.setInnerContent(home.heading)
      });
    }

    if (home?.intro) {
      rewriter = rewriter.on('.hero-content p', {
        element: element => element.setInnerContent(home.intro)
      });
    }
  }

  const output = rewriter.transform(asset);

  return new Response(output.body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache'
    }
  });
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);

      if (url.pathname.startsWith('/api/')) {
        return await api(request, env, url);
      }

      return await page(env, url);
    } catch (error) {
      console.error('Worker exception:', error);

      return json(
        { error: 'Internal server error' },
        500
      );
    }
  }
};
