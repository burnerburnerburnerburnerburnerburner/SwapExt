'use strict';

const $ = (id) => document.getElementById(id);
const items = new Map(); // id -> { id, file, target, state, detail, output, progress, row }
let nextId = 1;
let noticeTimer;

const BUSY = ['queued', 'converting'];
const PLURALS = {
  image: 'images', audio: 'audio', video: 'videos', document: 'documents', sheet: 'spreadsheets', data: 'data files', subtitle: 'subtitles', archive: 'archives',
};

const formatSize = (bytes) => {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const power = bytes ? Math.min(Math.floor(Math.log2(bytes) / 10), units.length - 1) : 0;
  return `${(bytes / 1024 ** power).toFixed(power && bytes / 1024 ** power < 10 ? 1 : 0)} ${units[power]}`;
};

const preferred = (file) => {
  const last = localStorage.getItem(`target:${file.category}`);
  return file.targets.includes(last) ? last : file.targets[0];
};

const options = (targets) => targets.map((target) => new Option(`.${target}`, target));

/* Adding files */

function add({ files, skipped, truncated }) {
  const known = new Set([...items.values()].map((item) => item.file.path));
  const fresh = files.filter((file) => !known.has(file.path));
  const rows = document.createDocumentFragment();
  for (const file of fresh) {
    const item = { id: nextId++, file, target: preferred(file), state: 'ready' };
    items.set(item.id, item);
    rows.append(createRow(item));
    renderRow(item);
  }
  $('list').append(rows);
  render();

  const notes = [];
  if (skipped.length === 1) notes.push(`${skipped[0]} isn’t a supported file type`);
  else if (skipped.length) notes.push(`${skipped.length} files skipped because their types aren’t supported`);
  if (truncated) notes.push('Only the first 1,000 files were added');
  if (notes.length) showNotice(notes.join('. '));
}

function showNotice(text) {
  $('notice').textContent = text;
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 7000);
}

/* Rows */

function createRow(item) {
  const row = $('row').content.firstElementChild.cloneNode(true);
  item.row = row;
  const { file } = item;
  row.querySelector('.name').textContent = file.name;
  row.querySelector('.name').title = file.path;
  row.querySelector('.from').textContent = `.${file.ext}`;
  const select = row.querySelector('.target');
  select.append(...options(file.targets));
  select.setAttribute('aria-label', `Convert ${file.name} to`);
  select.addEventListener('change', () => { setTarget(item, select.value); render(); });
  row.querySelector('.reveal').addEventListener('click', () => window.swapext.reveal(item.output));
  row.querySelector('.remove').addEventListener('click', () => {
    if (BUSY.includes(item.state)) window.swapext.cancel(item.id);
    else { items.delete(item.id); row.remove(); render(); }
  });
  return row;
}

function setTarget(item, target) {
  localStorage.setItem(`target:${item.file.category}`, target);
  if (item.target !== target) Object.assign(item, { target, state: 'ready', detail: undefined, output: undefined });
  renderRow(item);
}

function renderRow(item) {
  const { row, state, file } = item;
  const busy = BUSY.includes(state);
  row.dataset.state = state;
  const known = item.progress > 0;
  const detail = {
    ready: formatSize(file.size),
    queued: 'Waiting',
    converting: known ? `Converting, ${Math.round(item.progress * 100)}%` : 'Converting',
    done: `Saved as ${item.output?.split(/[\\/]/).pop()}${item.detail ? `. ${item.detail}` : ''}`,
    failed: item.detail,
  }[state];
  row.querySelector('.detail').textContent = detail;
  row.querySelector('.detail').title = detail;
  const select = row.querySelector('.target');
  select.value = item.target;
  select.disabled = busy;
  row.querySelector('.reveal').hidden = state !== 'done';
  row.querySelector('.remove').setAttribute('aria-label', `${busy ? 'Cancel' : 'Remove'} ${file.name}`);
  const bar = row.querySelector('.bar');
  bar.hidden = state !== 'converting';
  bar.classList.toggle('unknown', !known);
  bar.firstElementChild.style.width = known ? `${item.progress * 100}%` : '';
}

/* Everything around the rows */

function render() {
  const all = [...items.values()];
  const waiting = all.filter((item) => ['ready', 'failed'].includes(item.state));
  const busy = all.filter((item) => BUSY.includes(item.state));
  $('empty').hidden = all.length > 0;
  $('work').hidden = $('footer').hidden = !all.length;
  $('count').textContent = `${all.length} file${all.length === 1 ? '' : 's'}`;
  $('convert').disabled = !waiting.length;
  $('convert').textContent = waiting.length ? `Convert ${waiting.length === 1 ? '1 file' : `${waiting.length} files`}`
    : busy.length ? 'Converting…' : 'All done';
  $('clear').textContent = busy.length ? 'Cancel all' : 'Clear';
  renderBulk(waiting);
}

/** Offers one picker per type when several files of that type are waiting. */
function renderBulk(waiting) {
  const groups = Map.groupBy(waiting, (item) => item.file.category);
  $('bulk').replaceChildren(...[...groups].filter(([, group]) => group.length > 1).map(([category, group]) => {
    const label = document.createElement('label');
    const select = document.createElement('select');
    const shared = [...new Set(group.flatMap((item) => item.file.targets))];
    const current = new Set(group.map((item) => item.target));
    const mixed = new Option('Mixed', '');
    mixed.hidden = true;
    select.append(mixed, ...options(shared));
    select.value = current.size === 1 ? [...current][0] : '';
    select.addEventListener('change', () => {
      for (const item of group) if (item.file.targets.includes(select.value)) setTarget(item, select.value);
      render();
    });
    label.append(`All ${PLURALS[category]} to`, select);
    return label;
  }));
}

/* Converting */

function convert() {
  const outputDir = $('destination').value || undefined;
  const jobs = [...items.values()].filter((item) => ['ready', 'failed'].includes(item.state));
  for (const item of jobs) {
    Object.assign(item, { state: 'queued', progress: 0, detail: undefined });
    renderRow(item);
  }
  window.swapext.convert(jobs.map(({ id, file, target }) => ({ id, input: file.path, target, outputDir })));
  render();
}

window.swapext.onJob((message) => {
  const item = items.get(message.id);
  if (!item) return;
  if (message.type === 'started') Object.assign(item, { state: 'converting', progress: 0 });
  if (message.type === 'progress') item.progress = message.value;
  if (message.type === 'done') Object.assign(item, { state: 'done', output: message.output, detail: message.note });
  if (message.type === 'failed') Object.assign(item, { state: 'failed', detail: message.message });
  if (message.type === 'cancelled') item.state = 'ready';
  renderRow(item);
  if (message.type !== 'progress') render();
});

/* Where results are saved */

let destination = '';

function setDestination(folder) {
  destination = folder;
  const select = $('destination');
  select.querySelector('[data-folder]')?.remove();
  if (folder) {
    const option = new Option(folder, folder);
    option.dataset.folder = '';
    select.insertBefore(option, select.lastElementChild);
  }
  select.value = folder;
  select.title = folder;
  localStorage.setItem('destination', folder);
}

$('destination').addEventListener('change', async (event) => {
  if (event.target.value !== 'choose') { setDestination(event.target.value); return; }
  event.target.value = destination;
  const folder = await window.swapext.chooseFolder();
  if (folder) setDestination(folder);
});
setDestination(localStorage.getItem('destination') || '');

/* Buttons */

const chooseFiles = async () => add(await window.swapext.chooseFiles());
$('choose').addEventListener('click', chooseFiles);
$('add').addEventListener('click', chooseFiles);
$('convert').addEventListener('click', convert);
$('clear').addEventListener('click', () => {
  const busy = [...items.values()].filter((item) => BUSY.includes(item.state));
  if (busy.length) { busy.forEach((item) => window.swapext.cancel(item.id)); return; }
  items.clear();
  $('list').replaceChildren();
  render();
});

/* Drag and drop, anywhere in the window */

const hasFiles = (event) => event.dataTransfer?.types.includes('Files');
let depth = 0; // dragenter and dragleave also fire for every child element

const setDragging = (on) => document.body.classList.toggle('dragging', on);

window.addEventListener('dragenter', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  depth += 1;
  setDragging(true);
});
window.addEventListener('dragleave', (event) => {
  if (!hasFiles(event)) return;
  depth = Math.max(0, depth - 1);
  if (!depth) setDragging(false);
});
window.addEventListener('dragover', (event) => {
  event.preventDefault();
  event.dataTransfer.dropEffect = hasFiles(event) ? 'copy' : 'none';
});
window.addEventListener('drop', async (event) => {
  event.preventDefault();
  depth = 0;
  setDragging(false);
  if (hasFiles(event)) add(await window.swapext.inspectDropped([...event.dataTransfer.files]));
});

render();
