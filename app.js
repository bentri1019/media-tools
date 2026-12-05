const megabyte = 1024 * 1024;
const maxInput = 32 * megabyte;
const maxDownload = 96 * megabyte;
const imageTypes = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'];
const videoTypes = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'mpeg', 'mpg', 'ogv'];
const audioTypes = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'aiff', 'aif', 'wma'];
const mimeTypes = {
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg',
};
const audioArgs = ['-map', '0:a:0', '-vn'];
const outputArgs = {
  mp4: ['-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart'],
  mp3: [...audioArgs, '-c:a', 'libmp3lame', '-q:a', '3'],
  wav: [...audioArgs, '-c:a', 'pcm_s16le'],
  flac: [...audioArgs, '-c:a', 'flac'],
  ogg: [...audioArgs, '-c:a', 'libvorbis', '-q:a', '4'],
};

const previousPair = new URLSearchParams(location.hash.slice(1));
if (location.hostname === 'bentri1019.github.io' && /^[A-Za-z0-9_-]{43}$/.test(previousPair.get('key')) && /^[0-9]{1,5}$/.test(previousPair.get('port'))) {
  const previous = new URL('./pc/', location.href);
  previous.hash = previousPair.toString();
  location.replace(previous.href);
}

const downloadForm = document.querySelector('#download-form');
const downloadField = document.querySelector('#media-url');
const downloadStatus = document.querySelector('#download-status');
const downloadOrigin = document.querySelector('#download-origin');
const convertForm = document.querySelector('#convert-form');
const inputFile = document.querySelector('#input-file');
const preset = document.querySelector('#preset');
const convertStatus = document.querySelector('#convert-status');
const convertProgress = document.querySelector('#convert-progress');
const results = document.querySelector('#results');
const jobs = document.querySelector('#jobs');
const downloadButton = downloadForm.querySelector('button');
const convertButton = convertForm.querySelector('button');
let engine;
let converting = false;

inputFile.accept = [...imageTypes, ...videoTypes, ...audioTypes].map((ext) => `.${ext}`).join(',');

function message(node, value, error = false) {
  node.textContent = value;
  node.classList.toggle('error', error);
}

function extension(name) {
  return name.match(/\.([^.]+)$/)?.[1].toLowerCase() ?? '';
}

function availableFormats(ext) {
  if (imageTypes.includes(ext)) return ['jpg', 'png', 'webp'].filter((format) => format !== (ext === 'jpeg' ? 'jpg' : ext));
  if (videoTypes.includes(ext)) return ['mp4', 'mp3', 'wav', 'flac', 'ogg'];
  if (audioTypes.includes(ext)) return ['mp3', 'wav', 'flac', 'ogg'].filter((format) => format !== ext);
  return [];
}

function addFile(name, blob) {
  const item = document.createElement('li');
  item.className = 'job';
  const title = document.createElement('strong');
  title.className = 'job-name';
  title.textContent = name;
  const link = document.createElement('a');
  link.className = 'file-link';
  link.download = name;
  link.href = URL.createObjectURL(blob);
  link.textContent = '파일 받기';
  link.setAttribute('aria-label', `${name} 파일 받기`);
  item.append(title, link);
  jobs.prepend(item);
  if (jobs.children.length > 3) {
    URL.revokeObjectURL(jobs.lastElementChild.querySelector('a').href);
    jobs.lastElementChild.remove();
  }
  results.hidden = false;
}

async function readMedia(url) {
  let response;
  try {
    response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(120000) });
  } catch {
    throw Error('브라우저가 이 주소의 파일을 가져올 수 없습니다. 원본 링크를 열어 저장할 수 있는지 확인해 주세요.');
  }
  if (!response.ok || !response.body) throw Error(`파일을 가져오지 못했습니다. 응답 코드 ${response.status}`);
  const type = response.headers.get('Content-Type')?.split(';')[0] ?? '';
  let name;
  try { name = decodeURIComponent(new URL(response.url || url).pathname.split('/').at(-1)); }
  catch { name = ''; }
  const ext = extension(name);
  if (!/^(video|audio|image)\//i.test(type) && !(['', 'application/octet-stream'].includes(type) && [...imageTypes, ...audioTypes, ...videoTypes].includes(ext))) {
    await response.body.cancel();
    throw Error('미디어 파일의 직접 주소를 입력해 주세요.');
  }
  if (Number(response.headers.get('Content-Length')) > maxDownload) {
    await response.body.cancel();
    throw Error('96MB 이하의 파일을 저장할 수 있습니다.');
  }
  if (!name || !ext) {
    const knownExtension = Object.entries(mimeTypes).find(([, mime]) => mime === type)?.[0];
    name = knownExtension ? `media.${knownExtension}` : (name || 'media');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxDownload) throw Error('96MB 이하의 파일을 저장할 수 있습니다.');
      chunks.push(value);
    }
    if (size === 0) throw Error('원본 파일이 비어 있습니다.');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return { name: name.replace(/[\\/\p{Cc}]/gu, '_'), blob: new Blob(chunks, { type: 'application/octet-stream' }) };
}

async function imageTo(file, format) {
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height > 24000000) throw Error('2400만 픽셀 이하의 이미지를 선택해 주세요.');
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { alpha: format !== 'jpg' });
    if (format === 'jpg') {
      context.fillStyle = '#fff';
      context.fillRect(0, 0, bitmap.width, bitmap.height);
    }
    context.drawImage(bitmap, 0, 0);
    const result = await new Promise((done) => canvas.toBlob(done, mimeTypes[format], 0.92));
    if (!result || result.type !== mimeTypes[format]) throw Error('이 브라우저에서 선택한 이미지 형식을 만들 수 없습니다.');
    return result;
  } finally {
    bitmap.close();
  }
}

async function loadEngine() {
  if (engine?.loaded) return engine;
  message(convertStatus, '변환 엔진을 불러오는 중입니다. 처음에는 약 32MB를 받습니다.');
  const { FFmpeg } = await import('./vendor/ffmpeg/index.js');
  engine = new FFmpeg();
  engine.on('progress', ({ progress }) => {
    if (Number.isFinite(progress) && progress > 0) convertProgress.value = Math.min(99, progress * 100);
  });
  try {
    await engine.load({
      coreURL: new URL('./vendor/core/ffmpeg-core.js', import.meta.url).href,
      wasmURL: new URL('./vendor/core/ffmpeg-core.wasm', import.meta.url).href,
    });
    return engine;
  } catch (error) {
    engine.terminate();
    engine = undefined;
    throw Error('변환 엔진을 불러오지 못했습니다. 페이지를 새로고침하고 다시 시도해 주세요.', { cause: error });
  }
}

async function mediaTo(file, format) {
  const tool = await loadEngine();
  const input = `source.${extension(file.name)}`;
  const output = `result.${format}`;
  message(convertStatus, '이 브라우저에서 변환하고 있습니다.');
  convertProgress.hidden = false;
  convertProgress.removeAttribute('value');
  try {
    await tool.writeFile(input, new Uint8Array(await file.arrayBuffer()));
    const code = await tool.exec(['-i', input, '-map_metadata', '-1', ...outputArgs[format], '-fs', String(maxDownload + 1), output], 180000);
    if (code !== 0) throw Error('변환을 완료하지 못했습니다. 원본 형식이나 파일 상태를 확인해 주세요.');
    const data = await tool.readFile(output);
    if (data.byteLength > maxDownload) throw Error('변환 결과가 96MB를 초과합니다.');
    if (data.byteLength === 0) throw Error('변환 결과가 비어 있습니다.');
    return new Blob([data], { type: mimeTypes[format] });
  } finally {
    await Promise.allSettled([tool.deleteFile(input), tool.deleteFile(output)]);
    convertProgress.hidden = true;
  }
}

downloadForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  downloadOrigin.hidden = true;
  let url;
  try { url = new URL(downloadField.value.trim()); } catch { /* Validate below. */ }
  if (!url || url.protocol !== 'https:' || url.username || url.password) {
    message(downloadStatus, 'https://로 시작하는 파일 주소를 입력해 주세요.', true);
    return;
  }
  downloadButton.disabled = true;
  message(downloadStatus, '파일을 가져오는 중…');
  try {
    const { name, blob } = await readMedia(url.href);
    addFile(name, blob);
    message(downloadStatus, '가져온 파일은 완료된 파일에서 받으실 수 있습니다.');
  } catch (error) {
    downloadOrigin.href = url.href;
    downloadOrigin.hidden = false;
    message(downloadStatus, error.message, true);
  } finally {
    downloadButton.disabled = false;
  }
});

inputFile.addEventListener('change', () => {
  const file = inputFile.files[0];
  const choices = availableFormats(extension(file?.name ?? ''));
  const placeholder = file ? '지원되는 변환 형식이 없습니다' : '먼저 파일을 선택해 주세요';
  preset.replaceChildren(...(choices.length ? choices.map((format) => new Option(format.toUpperCase(), format)) : [new Option(placeholder, '')]));
  preset.disabled = choices.length === 0;
  convertButton.disabled = converting || !preset.value;
  message(convertStatus, extension(file?.name ?? '') === 'gif' ? '움직이는 GIF는 첫 장을 이미지로 저장합니다.' : '');
});

convertForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = inputFile.files[0];
  const format = preset.value;
  if (converting || !file || !availableFormats(extension(file.name)).includes(format)) return;
  if (!file.size || file.size > maxInput) {
    message(convertStatus, '비어 있지 않은 32MB 이하의 파일을 선택해 주세요.', true);
    return;
  }
  converting = true;
  convertButton.disabled = true;
  preset.disabled = true;
  inputFile.disabled = true;
  message(convertStatus, '이 브라우저에서 변환하고 있습니다.');
  try {
    const blob = imageTypes.includes(extension(file.name)) ? await imageTo(file, format) : await mediaTo(file, format);
    addFile(`${file.name.slice(0, file.name.lastIndexOf('.'))}.${format}`, blob);
    message(convertStatus, '변환한 파일은 완료된 파일에서 받으실 수 있습니다.');
  } catch (error) {
    message(convertStatus, error.message || '파일을 변환할 수 없습니다.', true);
  } finally {
    converting = false;
    convertButton.disabled = false;
    preset.disabled = false;
    inputFile.disabled = false;
  }
});
