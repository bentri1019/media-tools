import { spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { BlockList, connect } from 'node:net';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

export const ytDlp = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
export const ffmpeg = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
export const maxFileSize = 64 * 1024 * 1024;

const video = ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v'];
const audio = ['mp3', 'wav', 'aac', 'm4a', 'flac', 'ogg', 'opus'];
const image = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'];
const sound = ['-map', '0:a:0', '-vn'];
const still = ['-map', '0:v:0', '-frames:v', '1', '-an'];

export const formats = {
  mp4: { inputs: video, args: ['-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart'] },
  mp3: { inputs: [...audio, ...video], args: [...sound, '-c:a', 'libmp3lame', '-q:a', '2'] },
  wav: { inputs: [...audio, ...video], args: [...sound, '-c:a', 'pcm_s16le'] },
  flac: { inputs: [...audio, ...video], args: [...sound, '-c:a', 'flac'] },
  jpg: { inputs: image, args: [...still, '-c:v', 'mjpeg', '-q:v', '3', '-update', '1'] },
  png: { inputs: image, args: [...still, '-c:v', 'png', '-update', '1'] },
  webp: { inputs: image, args: [...still, '-c:v', 'libwebp', '-quality', '85'] },
};

const internal = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) internal.addSubnet(address, bits);

async function startProxy() {
  const sockets = new Set();
  let received = 0;
  const server = createServer((req, res) => res.writeHead(405).end());
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('connect', async (req, client, head) => {
    client.on('error', () => client.destroy());
    client.setTimeout(20000, () => client.destroy());
    const host = /^([a-z0-9.-]{1,253}):443$/i.exec(req.url)?.[1];
    try {
      if (!host) throw Error('HTTPS required');
      const addresses = await lookup(host, { family: 4, all: true });
      if (!addresses.length || addresses.some(({ address }) => internal.check(address))) throw Error('External address required');
      if (client.destroyed) return;
      const upstream = connect({ host: addresses[0].address, port: 443 });
      client.once('close', () => upstream.destroy());
      upstream.once('close', () => client.destroy());
      upstream.on('error', () => client.destroy());
      upstream.setTimeout(20000, () => upstream.destroy());
      upstream.on('data', (chunk) => {
        received += chunk.length;
        if (received > maxFileSize * 2) for (const socket of sockets) socket.destroy();
      });
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        client.pipe(upstream).pipe(client);
      });
    } catch {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', done);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

function execute(executable, args, job) {
  return new Promise((done, fail) => {
    const linux = process.platform === 'linux';
    const child = spawn(executable, args, {
      cwd: job.dir, detached: linux, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LANG: 'C.UTF-8' },
    });
    const timer = setTimeout(() => {
      if (linux && child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* The process already exited. */ }
      } else child.kill();
    }, 180000);
    let diagnostic = '';
    child.stderr.on('data', (chunk) => { diagnostic = (diagnostic + chunk.toString()).slice(-6000); });
    createInterface({ input: child.stdout }).on('line', (line) => {
      const match = /^progress:\s*(\d+(?:\.\d+)?)%/.exec(line);
      if (match) job.progress = Math.min(Number(match[1]), 99);
    });
    child.once('error', fail);
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) done();
      else if (signal) fail(Error('처리 시간이 3분을 넘었습니다.'));
      else if (/login|sign in|HTTP Error 403|HTTP Error 429/i.test(diagnostic) && job.kind === 'download') {
        fail(Error('원본 사이트가 클라우드 서버의 다운로드 요청을 거부했습니다.'));
      } else {
        fail(Error(job.kind === 'download' ? '이 링크에서 미디어를 가져오지 못했습니다.' : '파일을 변환할 수 없습니다. 지원되는 원본 형식인지 확인해 주세요.'));
      }
    });
  });
}

export async function downloadMedia(url, format, job) {
  const proxy = await startProxy();
  try {
    await execute(ytDlp, [
      '--ignore-config', '--no-plugin-dirs', '--no-cache-dir', '--no-playlist', '--playlist-items', '1',
      '--proxy', proxy.url, '--socket-timeout', '15', '--retries', '1', '--fragment-retries', '1',
      '--downloader', 'native', '--fixup', 'never', '--no-js-runtimes', '--js-runtimes', 'node',
      '--max-filesize', '64M', '--newline', '--progress', '--progress-template', 'download:progress:%(progress._percent_str)s',
      '--no-simulate', '--encoding', 'utf-8', '--print-to-file', 'after_move:filepath', 'result.txt',
      '--windows-filenames', '-o', '%(title).120B [%(id)s].%(ext)s',
      ...(format === 'mp3'
        ? ['-x', '--audio-format', 'mp3']
        : ['-f', 'bv*[ext=mp4][height<=1080]+ba[ext=m4a]/b[ext=mp4][height<=?1080]', '--merge-output-format', 'mp4']),
      '--', url,
    ], job);
    const file = resolve(job.dir, (await readFile(join(job.dir, 'result.txt'), 'utf8')).trim());
    return { file, filename: basename(file) };
  } finally {
    proxy.close();
  }
}

export async function convertMedia(input, output, job) {
  const file = join(job.dir, `result.${output}`);
  await execute(ffmpeg, [
    '-hide_banner', '-v', 'error', '-nostdin', '-protocol_whitelist', 'file',
    '-format_whitelist', 'mov,matroska,avi,mp3,wav,aac,flac,ogg,png_pipe,jpeg_pipe,webp_pipe,bmp_pipe,gif',
    '-max_pixels', '20000000', '-threads', '1', '-i', input, '-threads', '1', '-filter_threads', '1',
    '-map_metadata', '-1', ...formats[output].args, '-fs', String(maxFileSize + 1), '-y', file,
  ], job);
  return { file, filename: `${job.title.slice(0, job.title.lastIndexOf('.'))}.${output}` };
}
