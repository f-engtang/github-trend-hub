'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { URL } = require('node:url');
const store = require('./lib/store');
const history = require('./lib/history');
const version = require('./lib/version');

const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function acceptsGzip(request) {
  return /\bgzip\b/i.test(request.headers['accept-encoding'] || '');
}

function sendBody(request, response, status, contentType, body, cacheControl) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  const useGzip = acceptsGzip(request) && buffer.length > 1024;
  const payload = useGzip ? zlib.gzipSync(buffer, { level: 6 }) : buffer;
  const headers = {
    'Content-Type': contentType,
    'Content-Length': payload.length,
    'Cache-Control': cacheControl,
    Vary: 'Accept-Encoding',
  };
  if (useGzip) headers['Content-Encoding'] = 'gzip';
  response.writeHead(status, headers);
  response.end(payload);
}

function sendJSON(request, response, status, payload) {
  const body = JSON.stringify(payload);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  };
  if (acceptsGzip(request) && body.length > 1024) {
    const gzipped = zlib.gzipSync(body, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gzipped.length;
    headers.Vary = 'Accept-Encoding';
    response.writeHead(status, headers);
    response.end(gzipped);
    return;
  }
  response.writeHead(status, headers);
  response.end(body);
}

function serveStatic(request, response, pathname) {
  let relative = decodeURIComponent(pathname);
  if (relative === '/' || relative === '') relative = '/index.html';

  const filePath = path.join(PUBLIC_DIR, path.normalize(relative).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    response.writeHead(403);
    response.end('Forbidden');
    return;
  }

  fs.stat(filePath, (error, stats) => {
    if (error || !stats.isFile()) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();

    // 发布平台要求所有请求携带 sharecode；在首页里把访问码注入到静态资源引用中，
    // 否则浏览器会因为资源请求缺少访问码而拿到 403，页面脚本和样式全部失效。
    if (ext === '.html') {
      const shareCode = parseQuery(request).get('sharecode');
      let html = fs.readFileSync(filePath, 'utf8');
      if (shareCode) {
        const suffix = `sharecode=${encodeURIComponent(shareCode)}`;
        html = html.replace(/(href|src)="(\/(?!api\/)[^"?#]+)"/g, (match, attr, url) => {
          const join = url.includes('?') ? '&' : '?';
          return `${attr}="${url}${join}${suffix}"`;
        });
      }
      sendBody(request, response, 200, MIME[ext], html, 'no-cache');
      return;
    }

    if (ext === '.webmanifest') {
      const shareCode = parseQuery(request).get('sharecode');
      let body = fs.readFileSync(filePath, 'utf8');
      if (shareCode) {
        const suffix = `sharecode=${encodeURIComponent(shareCode)}`;
        body = body.replace(/"src":\s*"(\/[^"?#]+)"/g, (match, url) => `"src": "${url}?${suffix}"`);
      }
      sendBody(request, response, 200, MIME[ext], body, 'no-cache');
      return;
    }

    const compressible = ['.js', '.css', '.json', '.svg', '.txt'].includes(ext);
    if (compressible) {
      const body = fs.readFileSync(filePath);
      sendBody(request, response, 200, MIME[ext] || 'application/octet-stream', body,
        ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=3600');
      return;
    }

    response.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'public, max-age=86400',
    });
    fs.createReadStream(filePath).pipe(response);
  });
}

function parseQuery(request) {
  return new URL(request.url, `http://${request.headers.host || 'localhost'}`).searchParams;
}

async function handleAPI(request, response, pathname) {
  const query = parseQuery(request);

  if (pathname === '/api/health') {
    return sendJSON(request, response, 200, { ok: true, time: new Date().toISOString() });
  }

  if (pathname === '/api/boards') {
    return sendJSON(request, response, 200, {
      updatedAt: new Date().toISOString(),
      boards: store.getAllBoards(),
      status: store.getStatus(),
    });
  }

  if (pathname === '/api/board') {
    const period = query.get('period') || 'daily';
    const board = store.getBoard(period);
    if (!board) return sendJSON(request, response, 400, { error: `不支持的榜单: ${period}` });
    return sendJSON(request, response, 200, board);
  }

  if (pathname === '/api/status') {
    return sendJSON(request, response, 200, { status: store.getStatus() });
  }

  if (pathname === '/api/version') {
    return sendJSON(request, response, 200, version.getVersionPayload(request, query));
  }

  if (pathname === '/api/updates') {
    return sendJSON(request, response, 200, {
      updates: history.getHistory(query.get('limit') || 30),
      currentVersion: version.APP_VERSION,
      serverTime: new Date().toISOString(),
    });
  }

  if (pathname === '/api/refresh') {
    const period = query.get('period');
    if (period) {
      const board = await store.refreshPeriod(period, true);
      return sendJSON(request, response, 200, board);
    }
    const boards = {};
    for (const key of store.ORDER) {
      boards[key] = await store.refreshPeriod(key, true);
    }
    return sendJSON(request, response, 200, { updatedAt: new Date().toISOString(), boards });
  }

  return sendJSON(request, response, 404, { error: '未知接口' });
}

function createServer() {
  return http.createServer(async (request, response) => {
    const pathname = new URL(request.url, `http://${request.headers.host || 'localhost'}`).pathname;

    try {
      if (pathname.startsWith('/api/')) {
        await handleAPI(request, response, pathname);
        return;
      }
      serveStatic(request, response, pathname);
    } catch (error) {
      console.error('[server] 请求处理失败:', error);
      if (!response.headersSent) sendJSON(request, response, 500, { error: error.message });
      else response.end();
    }
  });
}

let scheduler = null;
let server = null;

function startServer(options = {}) {
  const port = options.port ?? PORT;
  const host = options.host ?? HOST;

  store.loadCache();
  server = createServer();

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      console.log(`GitHub 热榜应用已启动: http://localhost:${port}`);

      // 启动后立刻后台拉取过期榜单，不阻塞首屏
      setTimeout(() => {
        store.refreshDue().catch((error) => console.error('[server] 初始刷新失败:', error.message));
      }, 300);

      // 每 10 分钟检查一次哪些榜单过期；服务持续运行时即为“自动拉取”
      if (!scheduler) {
        scheduler = setInterval(() => {
          store.refreshDue().catch((error) => console.error('[server] 定时刷新失败:', error.message));
        }, 10 * 60 * 1000);
        scheduler.unref?.();
      }

      resolve(server);
    });
  });
}

function stopServer() {
  if (scheduler) clearInterval(scheduler);
  scheduler = null;
  if (server) server.close();
  server = null;
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error('启动失败:', error);
    process.exit(1);
  });
}

module.exports = { createServer, startServer, stopServer };
