// ============================================================================
// server/api.js - Universal API Request Handler (/api/store & /api/owner)
// ============================================================================

import { authenticateOwner, isOwnerAuthenticated, lockOwnerSession } from './owner-auth.js';
import { getStore, updateStore } from './store-service.js';
import { getKulakanStore, createKulakan, payKulakan } from './kulakan-service.js';

function verifySameOriginForMutation(originHeader, hostHeader, forwardedHostHeader, hasBearerOrCustomHeader) {
  if (hasBearerOrCustomHeader) return true;
  if (!originHeader) return true;
  try {
    const originHost = new URL(originHeader).host;
    const expectedHost = (forwardedHostHeader || hostHeader || '').split(',')[0].trim();
    if (!expectedHost) return true;
    return originHost === expectedHost;
  } catch {
    return false;
  }
}

/**
 * Handle Node.js IncomingMessage & ServerResponse (Vite dev middleware)
 */
export async function handleNodeApi(req, res, env = {}) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.connection?.encrypted);
  const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '127.0.0.1';

  async function readJsonBody() {
    return new Promise((resolve, reject) => {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        if (!body) return resolve({});
        try {
          resolve(JSON.parse(body));
        } catch {
          const err = new Error('Format JSON tidak valid.');
          err.status = 400;
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  function sendJson(status, data, extraHeaders = {}) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Pragma': 'no-cache',
      ...extraHeaders
    });
    res.end(JSON.stringify(data));
  }

  const canEdit = isOwnerAuthenticated(req, env);

  try {
    if (pathname === '/api/store' && req.method === 'GET') {
      const result = await getStore(canEdit, env);
      return sendJson(200, result);
    }

    if (pathname === '/api/store' && req.method === 'POST') {
      const hasTokenHeader = Boolean(req.headers?.authorization || req.headers?.['x-owner-token']);
      if (!verifySameOriginForMutation(req.headers?.origin, req.headers?.host, req.headers?.['x-forwarded-host'], hasTokenHeader)) {
        return sendJson(403, { error: 'Origin tidak diizinkan.' });
      }
      const body = await readJsonBody();
      const result = await updateStore(body, canEdit, env);
      return sendJson(200, result);
    }

    if (pathname === '/api/kulakan' && req.method === 'GET') {
      const result = await getKulakanStore(canEdit, env);
      return sendJson(200, result);
    }

    if ((pathname === '/api/kulakan' || pathname.startsWith('/api/kulakan/')) && req.method !== 'GET') {
      if (!canEdit) {
        return sendJson(403, { error: 'Akses ditolak: hanya pemilik toko yang dapat mengubah data Kulakan Wisnu.' });
      }
      if (req.method === 'POST' && (pathname === '/api/kulakan' || pathname === '/api/kulakan/pay')) {
        const hasTokenHeader = Boolean(req.headers?.authorization || req.headers?.['x-owner-token']);
        if (!verifySameOriginForMutation(req.headers?.origin, req.headers?.host, req.headers?.['x-forwarded-host'], hasTokenHeader)) {
          return sendJson(403, { error: 'Origin tidak diizinkan.' });
        }
        const body = await readJsonBody();
        let result;
        if (pathname === '/api/kulakan/pay' || body.action === 'pay') {
          result = await payKulakan(body, canEdit, env);
        } else {
          result = await createKulakan(body, canEdit, env);
        }
        return sendJson(200, result);
      }
    }

    if (pathname === '/api/owner' && (req.method === 'POST' || req.method === 'DELETE')) {
      const body = req.method === 'DELETE' ? { action: 'logout' } : await readJsonBody();

      if (body.action === 'logout' || body.action === 'lock') {
        const lockRes = lockOwnerSession(isHttps);
        return sendJson(200, { success: true, canEdit: false }, {
          'Set-Cookie': lockRes.cookieHeader
        });
      }

      const authRes = authenticateOwner(body.code, clientIp, isHttps, env);
      if (!authRes.success) {
        return sendJson(authRes.status || 401, { error: authRes.error, canEdit: false });
      }

      return sendJson(200, { success: true, canEdit: true, token: authRes.token }, {
        'Set-Cookie': authRes.cookieHeader
      });
    }

    return sendJson(404, { error: `Endpoint tidak ditemukan: ${pathname}` });
  } catch (err) {
    const status = err.status || 500;
    return sendJson(status, {
      error: err.message || 'Terjadi kesalahan server.',
      currentRevision: err.currentRevision
    });
  }
}

/**
 * Handle Standard Fetch Request (Cloudflare Pages Functions / Workers)
 */
export async function handleFetchApi(request, env = {}) {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const isHttps = url.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
  const clientIp = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '127.0.0.1';

  const reqWrapper = {
    headers: {
      cookie: request.headers.get('cookie') || '',
      authorization: request.headers.get('authorization') || '',
      'x-owner-token': request.headers.get('x-owner-token') || ''
    }
  };

  const canEdit = isOwnerAuthenticated(reqWrapper, env);

  function jsonResponse(status, data, extraHeaders = {}) {
    return new Response(JSON.stringify(data), {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'Pragma': 'no-cache',
        ...extraHeaders
      }
    });
  }

  try {
    if (pathname === '/api/store' && request.method === 'GET') {
      const result = await getStore(canEdit, env);
      return jsonResponse(200, result);
    }

    if (pathname === '/api/store' && request.method === 'POST') {
      const hasTokenHeader = Boolean(request.headers.get('authorization') || request.headers.get('x-owner-token'));
      if (!verifySameOriginForMutation(
        request.headers.get('origin'),
        request.headers.get('host'),
        request.headers.get('x-forwarded-host'),
        hasTokenHeader
      )) {
        return jsonResponse(403, { error: 'Origin tidak diizinkan.' });
      }

      const body = await request.json().catch(() => ({}));
      const result = await updateStore(body, canEdit, env);
      return jsonResponse(200, result);
    }

    if (pathname === '/api/kulakan' && request.method === 'GET') {
      const result = await getKulakanStore(canEdit, env);
      return jsonResponse(200, result);
    }

    if ((pathname === '/api/kulakan' || pathname.startsWith('/api/kulakan/')) && request.method !== 'GET') {
      if (!canEdit) {
        return jsonResponse(403, { error: 'Akses ditolak: hanya pemilik toko yang dapat mengubah data Kulakan Wisnu.' });
      }
      if (request.method === 'POST' && (pathname === '/api/kulakan' || pathname === '/api/kulakan/pay')) {
        const hasTokenHeader = Boolean(request.headers.get('authorization') || request.headers.get('x-owner-token'));
        if (!verifySameOriginForMutation(
          request.headers.get('origin'),
          request.headers.get('host'),
          request.headers.get('x-forwarded-host'),
          hasTokenHeader
        )) {
          return jsonResponse(403, { error: 'Origin tidak diizinkan.' });
        }

        const body = await request.json().catch(() => ({}));
        let result;
        if (pathname === '/api/kulakan/pay' || body.action === 'pay') {
          result = await payKulakan(body, canEdit, env);
        } else {
          result = await createKulakan(body, canEdit, env);
        }
        return jsonResponse(200, result);
      }
    }

    if (pathname === '/api/owner' && (request.method === 'POST' || request.method === 'DELETE')) {
      const body = request.method === 'DELETE' ? { action: 'logout' } : await request.json().catch(() => ({}));

      if (body.action === 'logout' || body.action === 'lock') {
        const lockRes = lockOwnerSession(isHttps);
        return jsonResponse(200, { success: true, canEdit: false }, {
          'Set-Cookie': lockRes.cookieHeader
        });
      }

      const authRes = authenticateOwner(body.code, clientIp, isHttps, env);
      if (!authRes.success) {
        return jsonResponse(authRes.status || 401, { error: authRes.error, canEdit: false });
      }

      return jsonResponse(200, { success: true, canEdit: true, token: authRes.token }, {
        'Set-Cookie': authRes.cookieHeader
      });
    }

    return jsonResponse(404, { error: `Endpoint tidak ditemukan: ${pathname}` });
  } catch (err) {
    const status = err.status || 500;
    return jsonResponse(status, {
      error: err.message || 'Terjadi kesalahan server.',
      currentRevision: err.currentRevision
    });
  }
}
