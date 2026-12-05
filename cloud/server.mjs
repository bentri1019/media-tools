import { spawnSync } from 'node:child_process';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { convertMedia, downloadMedia, ffmpeg, formats, maxFileSize, ytDlp } from './media.mjs';

const port = Number(process.env.PORT ?? 8790);
const pagesOrigin = 'https://bentri1019.github.io';
const accessKey = process.env.MEDIA_ACCESS_KEY ?? '';
const uploadLimit = 32 * 1024 * 1024;
const resultLifetime = 15 * 60 * 1000;
const allowedOrigins = new Set([pagesOrigin, process.env.RENDER_EXTERNAL_URL, process.env.MEDIA_WEB_ORIGIN, `http://127.0.0.1:${port}`, `http://localhost:${port}`].filter(Boolean));
if (accessKey.length < 16 || accessKey.length > 128) throw Error('MEDIA_ACCESS_KEY must contain 16–128 characters');
const accessHash = hash(accessKey);
const workspace = await mkdtemp(join(resolve(process.env.MEDIA_JOB_ROOT ?? tmpdir()), 'media-tools-'));
const jobs = new Map();
let busy = false;

const downloadReady = spawnSync(ytDlp, ['--ignore-config', '--version'], { timeout: 10000, windowsHide: true }).status === 0;
const conversionReady = spawnSync(ffmpeg, ['-version'], { timeout: 10000, windowsHide: true }).status === 0;

class RequestError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function hash(value) {
  return createHash('sha256').update(value).digest();
}

function authorizedSession(req) {
  const key = req.headers['x-media-key'];
  const session = req.headers['x-media-session'];
  if (typeof key !== 'string' || !timingSafeEqual(hash(key), accessHash)) throw new RequestError(401, '실행 암호를 확인해 주세요.');
  if (typeof session !== 'string' || !/^[0-9a-f-]{36}$/i.test(session)) throw new RequestError(400, '페이지를 새로고침해 주세요.');
  return session;
}

function json(res, code, value) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function clientJob({ id, kind, title, state, progress, filename, error }) {
  return { id, kind, title, state, progress, filename, error };
}

async function deleteJob(job) {
  jobs.delete(job.id);
  if (dirname(job.dir) === workspace) await rm(job.dir, { recursive: true, force: true });
}

setInterval(() => {
  for (const job of jobs.values()) {
    if (!job.receiving && job.expires && job.expires <= Date.now()) void deleteJob(job).catch(console.error);
  }
}, 30000).unref();

async function jobFor(session, kind, title) {
  if (jobs.size >= 12) {
    const oldest = [...jobs.values()].find((job) => job.expires && !job.receiving);
    if (oldest) await deleteJob(oldest);
    else throw new RequestError(503, '서버에 저장 공간이 부족합니다. 잠시 후 다시 시도해 주세요.');
  }
  const id = randomUUID();
  const dir = join(workspace, id);
  await mkdir(dir);
  const job = { id, dir, session, kind, title, state: 'running', progress: null, receiving: false };
  jobs.set(id, job);
  return job;
}

async function finish(job, task) {
  try {
    const { file, filename } = await task();
    const path = await realpath(file);
    if (dirname(path) !== await realpath(job.dir)) throw Error('결과 파일을 확인할 수 없습니다.');
    const info = await stat(path);
    if (!info.isFile() || info.size === 0) throw Error('결과 파일이 비어 있습니다.');
    if (info.size >= maxFileSize) throw Error('결과가 64MB 제한을 초과합니다.');
    Object.assign(job, { path, filename, state: 'done', progress: 100 });
  } catch (error) {
    job.state = 'failed';
    job.error = error.code ? '결과 파일을 저장하지 못했습니다. 원본 파일이나 사이트를 확인해 주세요.' : error.message;
  } finally {
    job.expires = Date.now() + resultLifetime;
    busy = false;
  }
}

async function readRequest(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 8192) throw new RequestError(413, '영상 주소가 너무 깁니다.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new RequestError(400, '요청을 읽을 수 없습니다.'); }
}

async function download(req, res, session) {
  if (!downloadReady) throw new RequestError(503, '다운로드 도구를 시작하는 중입니다.');
  const body = await readRequest(req);
  let url;
  try { if (typeof body?.url === 'string') url = new URL(body.url); } catch { /* Invalid address. */ }
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) {
    throw new RequestError(400, 'https://로 시작하는 공개 영상 주소를 입력해 주세요.');
  }
  const { format } = body;
  if (!['mp3', 'mp4'].includes(format)) throw new RequestError(400, 'MP4 또는 MP3를 선택해 주세요.');
  const job = await jobFor(session, 'download', url.hostname);
  json(res, 202, clientJob(job));
  void finish(job, () => downloadMedia(url.href, format, job));
}

async function convert(req, res, session, url) {
  if (!conversionReady) throw new RequestError(503, '변환 도구를 시작하는 중입니다.');
  const title = url.searchParams.get('filename')?.replace(/[\\/\p{Cc}]/gu, '_');
  const extension = title ? extname(title).slice(1).toLowerCase() : '';
  const output = url.searchParams.get('format');
  if (!title || title.length > 180 || !Object.hasOwn(formats, output) || !formats[output].inputs.includes(extension)) {
    throw new RequestError(400, '원본 파일에 맞는 출력 형식을 선택해 주세요.');
  }
  const length = Number(req.headers['content-length']);
  if (length > uploadLimit) throw new RequestError(413, '32MB 이하의 파일을 선택해 주세요.');
  const job = await jobFor(session, 'convert', title);
  const input = join(job.dir, `source.${extension}`);
  let bytes = 0;
  const limit = new Transform({ transform(chunk, _, done) {
    bytes += chunk.length;
    if (bytes > uploadLimit) done(new RequestError(413, '32MB 이하의 파일을 선택해 주세요.'));
    else done(null, chunk);
  } });
  try {
    await pipeline(req, limit, createWriteStream(input, { flags: 'wx' }));
    if (!bytes) throw new RequestError(400, '빈 파일은 변환할 수 없습니다.');
  } catch (error) {
    await deleteJob(job);
    throw error;
  }
  json(res, 202, clientJob(job));
  void finish(job, async () => {
    try { return await convertMedia(input, output, job); }
    finally { await unlink(input).catch(() => {}); }
  });
}

const assets = {
  '/': ['web/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['web/app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['../web/style.css', 'text/css; charset=utf-8'],
};

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  try {
    const url = new URL(req.url, `http://localhost:${port}`);
    if (req.method === 'GET' && url.pathname === '/healthz') {
      return json(res, downloadReady && conversionReady ? 200 : 503, { ytDlp: downloadReady, ffmpeg: conversionReady });
    }
    if (req.method === 'GET' && Object.hasOwn(assets, url.pathname)) {
      const [path, type] = assets[url.pathname];
      const body = await readFile(join(import.meta.dirname, path));
      res.writeHead(200, { 'Content-Type': type });
      return res.end(body);
    }
    if (!url.pathname.startsWith('/api/')) throw new RequestError(404, '페이지를 찾을 수 없습니다.');
    const origin = req.headers.origin;
    if (origin) {
      if (!allowedOrigins.has(origin)) throw new RequestError(403, '이 사이트에서는 사용할 수 없습니다.');
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS' && origin) {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type, X-Media-Key, X-Media-Session' });
      return res.end();
    }

    const session = authorizedSession(req);
    if (req.method === 'GET' && url.pathname === '/api/status') {
      const presets = Object.entries(formats).map(([output, { inputs }]) => ({ output, inputs }));
      return json(res, 200, {
        downloadReady, conversionReady, uploadLimit, presets,
        jobs: [...jobs.values()].filter((job) => job.session === session).reverse().map(clientJob),
      });
    }
    if (req.method === 'POST' && ['/api/download', '/api/convert'].includes(url.pathname)) {
      if (busy) throw new RequestError(409, '다른 작업이 진행 중입니다. 잠시 후 다시 시도해 주세요.');
      busy = true;
      try {
        if (url.pathname === '/api/download') await download(req, res, session);
        else await convert(req, res, session, url);
      } catch (error) {
        busy = false;
        throw error;
      }
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/file/')) {
      const job = jobs.get(url.pathname.slice('/api/file/'.length));
      if (!job?.path || job.session !== session || job.expires <= Date.now()) throw new RequestError(404, '결과 파일이 없거나 만료됐습니다.');
      job.receiving = true;
      try {
        const info = await stat(job.path);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': info.size, 'Cache-Control': 'no-store' });
        return await pipeline(createReadStream(job.path), res);
      } finally { job.receiving = false; }
    }
    throw new RequestError(404, '페이지를 찾을 수 없습니다.');
  } catch (error) {
    if (res.headersSent || res.destroyed) return res.destroy();
    if (error instanceof RequestError) return json(res, error.code, { error: error.message });
    console.error(error);
    json(res, 500, { error: '서버가 작업을 완료하지 못했습니다.' });
  }
});

server.requestTimeout = 120000;
server.listen(port, process.env.RENDER ? '0.0.0.0' : process.env.MEDIA_BIND ?? '127.0.0.1', () => console.log(`Media tools ready on port ${port}`));
