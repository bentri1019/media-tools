const downloadForm = document.querySelector('#download-form');
const convertForm = document.querySelector('#convert-form');
const inputFile = document.querySelector('#input-file');
const presetSelect = document.querySelector('#preset');
const connection = document.querySelector('#connection');
const jobsList = document.querySelector('#jobs');
const empty = document.querySelector('#empty');
const downloadStatus = document.querySelector('#download-status');
const convertStatus = document.querySelector('#convert-status');
const connectActions = document.querySelector('#connect-actions');
const connectHelp = document.querySelector('#connect-help');
const connectLink = document.querySelector('#connect-link');
const connectNow = document.querySelector('#connect-now');
const hosted = location.origin === 'https://bentri1019.github.io';
let pairing;
let state;
let sending = false;
let lastJobs;

function connectFromLocalPage() {
  if (hosted) {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const candidate = fragment.has('key')
      ? { key: fragment.get('key'), port: Number(fragment.get('port')) }
      : history.state?.mediaPairing;
    if (candidate && /^[A-Za-z0-9_-]{43}$/.test(candidate.key) && Number.isInteger(candidate.port) && candidate.port > 0 && candidate.port <= 65535) {
      pairing = candidate;
    }
    if (location.hash) history.replaceState({ mediaPairing: pairing }, '', location.pathname + location.search);
    connectLink.href = 'http://127.0.0.1:8786/';
    connectActions.hidden = false;
  } else if (['localhost', '127.0.0.1'].includes(location.hostname)) {
    connectLink.href = '/pages/connect';
    connectLink.textContent = '공개 페이지에서 열기';
    connectActions.hidden = false;
  }
}

function apiUrl(path) {
  return hosted ? `http://127.0.0.1:${pairing.port}${path}` : path;
}

function requestApi(path, options) {
  if (!hosted) return fetch(path, options);
  const headers = new Headers(options?.headers);
  headers.set('X-Media-Pages-Key', pairing.key);
  return fetch(apiUrl(path), { ...options, headers, targetAddressSpace: 'loopback', credentials: 'omit', redirect: 'error' });
}

function message(element, text, error = false) {
  if (element.textContent !== text) element.textContent = text;
  element.classList.toggle('error', error);
}

function updateButtons() {
  const blocked = sending || !state || state.busy;
  downloadForm.querySelector('button').disabled = blocked || !state.downloaderVersion;
  convertForm.querySelector('button').disabled = blocked || !presetSelect.value;
}

function updatePresets() {
  const filename = inputFile.files[0]?.name;
  const extension = filename?.match(/\.([^.]+)$/)?.[1].toLowerCase();
  const available = state?.presets.filter((preset) => preset.inputs.includes(extension)) ?? [];
  const placeholder = filename ? '사용 가능한 변환 형식이 없습니다' : '먼저 파일을 선택해 주세요';
  presetSelect.replaceChildren(...(available.length
    ? available.map((preset) => new Option(preset.name.replace(/^To /, '').replace(/^\w+/, (format) => format.toUpperCase()), preset.name))
    : [new Option(placeholder, '')]));
  presetSelect.disabled = available.length === 0;
  updateButtons();
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function renderJobs(jobs) {
  const serialized = JSON.stringify(jobs);
  if (serialized === lastJobs) return;
  lastJobs = serialized;
  empty.hidden = jobs.length > 0;
  jobsList.replaceChildren(...jobs.map((job) => {
    const item = element('li', '', 'job');
    const info = element('div');
    info.append(element('strong', job.filename ?? job.title, 'job-name'), element('span', job.kind === 'download' ? 'yt-dlp' : 'File Converter', 'job-type'));
    item.append(info);
    if (job.state === 'done') {
      const link = element('a', '파일 받기', 'file-link');
      link.href = apiUrl(`/api/file/${job.id}`);
      link.setAttribute('aria-label', `${job.filename} 파일 받기`);
      item.append(link);
    } else if (job.state === 'failed') {
      item.append(element('span', '실패', 'job-label'), element('p', job.error, 'job-error'));
    } else {
      const label = job.progress === null ? '처리 중' : `${Math.floor(job.progress)}%`;
      const progress = element('progress');
      progress.max = 100;
      if (job.progress !== null) progress.value = job.progress;
      progress.setAttribute('aria-label', `${job.title} 진행률`);
      item.append(element('span', label, 'job-label'), progress);
    }
    return item;
  }));
}

async function refresh() {
  if (hosted && !pairing) {
    message(connection, '이 PC 연결 필요');
    message(connectHelp, '이 PC에서 도구를 실행한 후 ‘공개 페이지에서 열기’를 눌러 주세요.');
    updateButtons();
    return;
  }
  try {
    const res = await requestApi('/api/status');
    if (hosted && res.status === 403) {
      pairing = undefined;
      history.replaceState(null, '');
    }
    if (!res.ok) throw Error('연결 실패');
    const data = await res.json();
    const firstLoad = !state;
    state = data;
    message(connection, data.busy ? '이 PC에서 작업 중' : '이 PC에 연결됨');
    connection.classList.add('online');
    if (hosted) connectActions.hidden = true;
    if (firstLoad) {
      updatePresets();
      if (!data.downloaderVersion) message(downloadStatus, '이 PC에서 yt-dlp를 실행할 수 없습니다.', true);
      if (!data.presets.length) message(convertStatus, '이 PC에서 사용 가능한 File Converter 설정을 읽을 수 없습니다.', true);
      inputFile.accept = [...new Set(data.presets.flatMap((preset) => preset.inputs))].map((extension) => `.${extension}`).join(',');
    }
    renderJobs(data.jobs);
  } catch {
    state = undefined;
    message(connection, '이 PC와 연결이 끊겼습니다');
    connection.classList.remove('online');
    if (hosted) {
      renderJobs([]);
      message(connectHelp, '이 PC에서 도구가 실행 중인지 확인해 주세요. 브라우저가 이 PC 연결 권한을 요청하면 허용해 주세요.');
      if (connectNow) connectNow.hidden = !pairing;
      connectActions.hidden = false;
    }
  }
  updateButtons();
}

async function submit(path, body, type, status, waiting) {
  if (!state || state.busy || sending) return;
  sending = true;
  updateButtons();
  message(status, waiting);
  try {
    const headers = { 'Content-Type': type };
    if (!hosted) headers['X-Media-Token'] = state.csrfToken;
    const res = await requestApi(path, { method: 'POST', headers, body });
    const job = await res.json();
    if (!res.ok) throw Error(job.error);
    message(status, '작업을 시작했습니다. 진행 상황은 최근 작업에서 확인하세요.');
  } catch (error) {
    message(status, error.message || '작업을 시작할 수 없습니다.', true);
  } finally {
    await refresh();
    sending = false;
    updateButtons();
  }
}

downloadForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const body = JSON.stringify({ url: document.querySelector('#media-url').value, format: new FormData(downloadForm).get('format') });
  void submit('/api/download', body, 'application/json', downloadStatus, '다운로드를 요청하는 중…');
});

inputFile.addEventListener('change', () => {
  message(convertStatus, '');
  updatePresets();
});

convertForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const file = inputFile.files[0];
  if (!file || !state) return;
  if (file.size < 1 || file.size > state.uploadLimit) {
    message(convertStatus, '비어 있지 않은 256 MB 이하의 파일을 선택해 주세요.', true);
    return;
  }
  const query = new URLSearchParams({ filename: file.name, preset: presetSelect.value });
  void submit(`/api/convert?${query}`, file, 'application/octet-stream', convertStatus, '이 PC로 파일을 보내는 중…');
});

async function poll() {
  await refresh();
  if (!hosted || (pairing && state)) setTimeout(poll, state?.busy ? 1200 : 3500);
}

connectNow?.addEventListener('click', async () => {
  connectNow.disabled = true;
  await poll();
  connectNow.disabled = false;
});
connectFromLocalPage();
if (hosted && pairing && connectNow) {
  message(connection, '이 PC에 연결할 준비가 됐습니다');
  message(connectHelp, '아래 버튼을 누른 뒤 브라우저가 이 PC 연결 권한을 요청하면 허용해 주세요.');
  connectNow.hidden = false;
} else {
  void poll();
}
