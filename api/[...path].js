const net = require('node:net');

module.exports.config = {
  api: {
    bodyParser: false,
  },
};

function isPrivateOrLocalHost(hostname) {
  const host = String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');

  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  if (ipVersion === 6) {
    if (host === '::' || host === '::1') return true;
    if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true;
    if (host.startsWith('::ffff:')) {
      return isPrivateOrLocalHost(host.slice(7));
    }
    return false;
  }

  return false;
}

function parseAllowedBackend(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return { ok: false, reason: 'EMPTY' };

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'INVALID_URL' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'HTTPS_REQUIRED' };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, reason: 'DISALLOWED_COMPONENTS' };
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    return { ok: false, reason: 'PRIVATE_HOST_BLOCKED' };
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return { ok: true, baseUrl: `${parsed.origin}${cleanPath}` };
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.end(JSON.stringify(payload));
}

async function readRawBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

module.exports = async function handler(req, res) {
  const headerBackend = req.headers['x-ghost-backend-url'];
  const envBackend = process.env.BACKEND_TUNNEL_URL || process.env.BACKEND_URL || '';
  const rawBackend = typeof headerBackend === 'string' && headerBackend.trim()
    ? headerBackend
    : envBackend;

  if (!String(rawBackend || '').trim()) {
    return sendJson(res, 503, {
      detail: {
        error: 'BACKEND_OFFLINE',
        message: 'No live backend tunnel is configured. Connect a tunnel URL or continue in Demo mode.',
      },
    });
  }

  const check = parseAllowedBackend(rawBackend);
  if (!check.ok) {
    return sendJson(res, 400, {
      detail: {
        error: 'INVALID_BACKEND_URL',
        message: 'Backend URL must be a valid public HTTPS URL (localhost and private IPs are blocked).',
      },
    });
  }

  let incomingUrl;
  try {
    incomingUrl = new URL(req.url || '/api/health', 'https://proxy.sealvault.local');
  } catch {
    return sendJson(res, 400, {
      detail: {
        error: 'BAD_REQUEST',
        message: 'Malformed API request URL.',
      },
    });
  }

  const normalizedPath = incomingUrl.pathname.startsWith('/api')
    ? incomingUrl.pathname
    : `/api${incomingUrl.pathname.startsWith('/') ? '' : '/'}${incomingUrl.pathname}`;
  const targetUrl = `${check.baseUrl}${normalizedPath}${incomingUrl.search}`;

  const forwardHeaders = {
    'cache-control': 'no-store',
  };
  for (const name of ['accept', 'content-type', 'authorization', 'x-ghost-id', 'x-ghost-nonce', 'x-ghost-sig']) {
    const val = req.headers[name];
    if (typeof val === 'string' && val.length > 0) {
      forwardHeaders[name] = val;
    }
  }

  let bodyBuffer;
  try {
    bodyBuffer = await readRawBody(req);
  } catch {
    return sendJson(res, 400, {
      detail: { error: 'BAD_REQUEST', message: 'Failed to read request body.' },
    });
  }

  const timeoutMs = normalizedPath === '/api/admin/reset' ? 55000 : 8000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method || 'GET',
      headers: forwardHeaders,
      body: bodyBuffer,
      redirect: 'manual',
      signal: controller.signal,
    });

    const contentType = String(upstream.headers.get('content-type') || '');
    const rawResp = Buffer.from(await upstream.arrayBuffer());

    // Cloudflare quick-tunnel outages return HTTP 502/503/504/530 (often HTML error 1033)
    const isTunnelError =
      (upstream.status === 502 || upstream.status === 503 || upstream.status === 504 || upstream.status === 530) &&
      !contentType.toLowerCase().includes('application/json');

    if (isTunnelError) {
      return sendJson(res, 503, {
        detail: {
          error: 'BACKEND_OFFLINE',
          message: `Live backend tunnel returned HTTP ${upstream.status} and appears offline.`,
        },
      });
    }

    res.statusCode = upstream.status;
    if (contentType) {
      res.setHeader('Content-Type', contentType);
    }
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const retryAfter = upstream.headers.get('retry-after');
    if (retryAfter) {
      res.setHeader('Retry-After', retryAfter);
    }
    res.end(rawResp);
  } catch (err) {
    const timedOut = err && err.name === 'AbortError';
    return sendJson(res, 503, {
      detail: {
        error: 'BACKEND_OFFLINE',
        message: timedOut
          ? 'Live backend request timed out — server or tunnel may be offline.'
          : 'Live backend server is offline or unreachable.',
      },
    });
  } finally {
    clearTimeout(timer);
  }
};
