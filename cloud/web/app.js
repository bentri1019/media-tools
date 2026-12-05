const api = document.documentElement.dataset.api || location.origin;
const accessForm = document.querySelector('#access-form');
const accessMessage = document.querySelector('#access-message');
const connection = document.querySelector('#connection');
const downloadForm = document.querySelector('#download-form');
const convertForm = document.querySelector('#convert-form');
const inputFile = document.querySelector('#input-file');
const preset = document.querySelector('#preset');
const jobList = document.querySelector('#jobs');
const session = sessionStorage.getItem('cloud-media-session') ?? crypto.randomUUID();
sessionStorage.setItem('cloud-media-session', session);
let key;
let state;
let submitting = false;
let timer;
let displayedJobs;

function message(node, text, error = false) {
  node.textContent = text;
  node.classList.toggle('error', error);
}

async function request(path, options = {}) {
  const headers = new Headers(options.headers);
  headers.set('X-Media-Key', key);
  headers.set('X-Media-Session', session);
  const res = await fetch(new URL(path, api), { ...options, headers, cache: 'no-store', credentials: 'omit' });
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    throw Error(payload?.error ?? '클라우드 서버가 준비되는 중입니다. 잠시 후 다시 연결해 주세요.');
  }
  return res;
}

function updateButtons() {
  const busy = submitting || state?.jobs.some((job) => job.state === 'running');
  downloadForm.querySelector('button').disabled = busy || !state?.downloadReady;
  convertForm.querySelector('button').disabled = busy || !state?.conversionReady || !preset.value;
}

function applyPresets() {
  const extension = inputFile.files[0]?.name.split('.').at(-1).toLowerCase();
  const available = state?.presets.filter((item) => item.inputs.includes(extension)) ?? [];
  preset.replaceChildren(...(available.length
    ? available.map(({ output }) => new Option(output.toUpperCase(), output))
    : [new Option(extension ? '지원되는 변환 형식이 없습니다' : '먼저 파일을 선택해 주세요', '')]));
  preset.disabled = !available.length;
  updateButtons();
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function receive(job, button, error) {
  button.disabled = true;
  try {
    const res = await request(`/api/file/${job.id}`);
    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = job.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (failure) {
    message(error, failure.message, true);
  } finally {
    button.disabled = false;
  }
}

function renderJobs(jobs) {
  const snapshot = JSON.stringify(jobs);
  if (snapshot === displayedJobs) return;
  displayedJobs = snapshot;
  jobList.replaceChildren(...jobs.map((job) => {
    const row = element('li', '', 'job');
    const title = element('div');
    title.append(element('strong', job.filename ?? job.title, 'job-name'), element('span', job.kind === 'download' ? 'yt-dlp' : 'FFmpeg', 'job-type'));
    row.append(title);
    const error = element('p', job.error, 'job-error');
    if (job.state === 'done') {
      const button = element('button', '파일 받기', 'file-link');
      button.type = 'button';
      button.setAttribute('aria-label', `${job.filename} 파일 받기`);
      button.addEventListener('click', () => void receive(job, button, error));
      row.append(button);
    } else if (job.state === 'failed') {
      row.append(element('span', '실패', 'job-label'));
    } else {
      row.append(element('span', job.progress === null ? '처리 중' : `${Math.floor(job.progress)}%`, 'job-label'));
      const progress = document.createElement('progress');
      progress.max = 100;
      if (job.progress !== null) progress.value = job.progress;
      progress.setAttribute('aria-label', `${job.title} 진행률`);
      row.append(progress);
    }
    row.append(error);
    return row;
  }));
}

async function refresh() {
  clearTimeout(timer);
  const firstLoad = !state;
  state = await (await request('/api/status', { signal: AbortSignal.timeout(85000) })).json();
  if (firstLoad) {
    inputFile.accept = [...new Set(state.presets.flatMap(({ inputs }) => inputs))].map((value) => `.${value}`).join(',');
    applyPresets();
  }
  const working = state.jobs.some((job) => job.state === 'running');
  message(connection, working ? '클라우드에서 작업 중' : '클라우드에 연결됨');
  connection.classList.add('online');
  renderJobs(state.jobs);
  updateButtons();
  if (working) {
    timer = setTimeout(() => void refresh().catch(() => {
      message(connection, '클라우드 연결을 다시 확인하는 중');
      timer = setTimeout(() => void refresh().catch(() => {
        message(connection, '클라우드 연결이 끊겼습니다. 새로고침해 주세요.');
        connection.classList.remove('online');
      }), 3000);
    }), 1800);
  }
}

accessForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = accessForm.querySelector('button');
  const field = accessForm.querySelector('input');
  key = field.value;
  button.disabled = true;
  message(accessMessage, '클라우드 서버에 연결하는 중…');
  try {
    await refresh();
    field.value = '';
    document.querySelector('#access').hidden = true;
    document.querySelector('#workspace').hidden = false;
    document.querySelector('#media-url').focus();
  } catch (error) {
    key = undefined;
    message(accessMessage, error.message, true);
  } finally {
    button.disabled = false;
  }
});

async function submit(endpoint, body, type, status) {
  submitting = true;
  updateButtons();
  message(status, '요청을 보내는 중…');
  try {
    await request(endpoint, { method: 'POST', headers: { 'Content-Type': type }, body });
    message(status, '작업을 시작했습니다. 최근 작업에서 확인하실 수 있습니다.');
    await refresh();
  } catch (error) {
    message(status, error.message, true);
  } finally {
    submitting = false;
    updateButtons();
  }
}

downloadForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const body = JSON.stringify({ url: document.querySelector('#media-url').value, format: new FormData(downloadForm).get('format') });
  void submit('/api/download', body, 'application/json', document.querySelector('#download-message'));
});

inputFile.addEventListener('change', applyPresets);
convertForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const file = inputFile.files[0];
  const status = document.querySelector('#convert-message');
  if (!file?.size || file.size > state.uploadLimit) {
    message(status, '비어 있지 않은 32MB 이하의 파일을 선택해 주세요.', true);
    return;
  }
  const query = new URLSearchParams({ filename: file.name, format: preset.value });
  void submit(`/api/convert?${query}`, file, 'application/octet-stream', status);
});
