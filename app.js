/* PDF Manager – compila e firma PDF nel browser.
 * pdf.js disegna le pagine, pdf-lib produce il PDF finale.
 * Le coordinate degli oggetti sono in "unità pagina" (punti PDF a zoom 1),
 * così lo zoom non le altera. */
'use strict';

pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';

const SIGS_KEY = 'pdfmanager.signatures';
const OLD_SIG_KEY = 'pdfmanager.signature';
const THEME_KEY = 'pdfmanager.theme';
const TEXT_PAD = 2;        // padding del box di testo, in unità pagina
const LINE_H = 1.2;        // interlinea del testo
const BASELINE = 0.9465;   // baseline della 1a riga (Helvetica, line-height 1.2)
const MARK_SIZE = 14;      // lato di spunte e croci, in punti

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const viewer = $('#viewer');

const state = {
  bytes: null,         // Uint8Array del PDF originale
  fileName: 'documento.pdf',
  pdf: null,           // documento pdf.js
  pages: [],           // { page, vp1, annots, el, overlay, canvas, vp, ... }
  scale: 1,
  objects: [],         // { id, type:'image'|'text', page, x, y, w, h, src | text,size,color, mark? }
  fields: new Map(),   // nome campo -> { kind, value, dirty, els: [] }
  selected: null,
  placing: null,       // null | 'text' | 'check' | 'cross' | 'date'
  activePage: 0,
  currentPage: 0,
  color: '#000000',
  history: [],
  hIndex: -1,
};
let nextId = 1;

/* =================== utilità =================== */
function toast(msg, { type = 'ok', ms = 2800 } = {}) {
  const box = $('#toasts');
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.innerHTML = `<span class="ti">${type === 'err' ? '!' : type === 'info' ? 'i' : '✓'}</span><span></span>`;
  t.lastChild.textContent = msg;
  box.append(t);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 220); }, ms);
}

const isEditable = (el) =>
  el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) &&
  !(el.tagName === 'INPUT' && /^(checkbox|radio|file|color|button)$/.test(el.type));

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const icon = (name) => `<svg class="i"><use href="#i-${name}"/></svg>`;

function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = src;
  });
}

/* Converte qualsiasi immagine in PNG (ridimensionata se enorme). */
async function toPng(blobOrSrc) {
  const src = typeof blobOrSrc === 'string' ? blobOrSrc : URL.createObjectURL(blobOrSrc);
  try {
    const img = await loadImage(src);
    const k = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return { src: c.toDataURL('image/png'), w: c.width, h: c.height };
  } finally {
    if (typeof blobOrSrc !== 'string') URL.revokeObjectURL(src);
  }
}

/* Rende trasparente lo sfondo chiaro e ritaglia i bordi vuoti. */
async function removeWhite(src) {
  const img = await loadImage(src);
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height);
  const p = d.data;
  const hi = 225, lo = 150;
  for (let i = 0; i < p.length; i += 4) {
    const lum = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
    const a = lum >= hi ? 0 : lum <= lo ? 255 : Math.round(255 * (hi - lum) / (hi - lo));
    p[i + 3] = Math.min(p[i + 3], a);
  }
  ctx.putImageData(d, 0, 0);
  return trimCanvas(c);
}

function trimCanvas(c) {
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] > 10) {
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return { src: c.toDataURL('image/png'), w: width, h: height };
  const m = 6;
  x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m);
  x1 = Math.min(width - 1, x1 + m); y1 = Math.min(height - 1, y1 + m);
  const o = document.createElement('canvas');
  o.width = x1 - x0 + 1; o.height = y1 - y0 + 1;
  o.getContext('2d').drawImage(c, x0, y0, o.width, o.height, 0, 0, o.width, o.height);
  return { src: o.toDataURL('image/png'), w: o.width, h: o.height };
}

/* Spunta o croce disegnata come PNG (così segue la stessa strada delle firme). */
function makeMark(kind, color) {
  const c = document.createElement('canvas');
  c.width = c.height = 160;
  const ctx = c.getContext('2d');
  ctx.strokeStyle = color;
  ctx.lineWidth = 22;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  if (kind === 'check') { ctx.moveTo(26, 86); ctx.lineTo(64, 124); ctx.lineTo(136, 38); }
  else { ctx.moveTo(34, 34); ctx.lineTo(126, 126); ctx.moveTo(126, 34); ctx.lineTo(34, 126); }
  ctx.stroke();
  return c.toDataURL('image/png');
}

const today = () => {
  const d = new Date();
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
};

/* =================== apertura PDF =================== */
async function openPdf(file) {
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    const pdf = await pdfjsLib.getDocument({ data: buf.slice() }).promise;
    state.pages.forEach((p) => p.task?.cancel());
    state.bytes = buf;
    state.fileName = file.name || 'documento.pdf';
    state.pdf = pdf;
    state.objects = [];
    state.fields = new Map();
    state.selected = null;
    state.pages = [];
    state.activePage = state.currentPage = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const annots = await page.getAnnotations({ intent: 'display' });
      state.pages.push({ page, vp1: page.getViewport({ scale: 1 }), annots });
    }
    collectFields();
    document.body.classList.add('has-doc');
    document.title = state.fileName + ' – PDF Manager';
    $('#outName').value = state.fileName.replace(/\.pdf$/i, '') + '_compilato.pdf';
    state.scale = fitScale();
    renderAll();
    buildThumbs();
    viewer.scrollTop = 0;
    state.history = []; state.hIndex = -1;
    snapshot();
    select(null);
    updateCurrentPage();
    const n = state.fields.size;
    toast(n ? `${n} campi compilabili trovati` : 'PDF aperto: aggiungi testo o la tua firma', { type: n ? 'ok' : 'info' });
  } catch (err) {
    console.error(err);
    toast(err && err.name === 'PasswordException'
      ? 'Questo PDF è protetto da password'
      : 'Non riesco ad aprire questo file come PDF', { type: 'err', ms: 4000 });
  }
}

function fitScale() {
  const maxW = Math.max(...state.pages.map((p) => p.vp1.width));
  const pad = innerWidth <= 760 ? 14 : 48;
  return clamp((viewer.clientWidth - pad) / maxW, 0.3, 1.6);
}

function collectFields() {
  for (const p of state.pages) {
    for (const a of p.annots) {
      if (a.subtype !== 'Widget' || !a.fieldName || a.hidden) continue;
      let kind = null, value = a.fieldValue;
      if (a.fieldType === 'Tx') { kind = 'text'; value = value ?? ''; }
      else if (a.fieldType === 'Btn' && a.checkBox) { kind = 'check'; value = !!value && value !== 'Off'; }
      else if (a.fieldType === 'Btn' && a.radioButton) { kind = 'radio'; value = value && value !== 'Off' ? value : null; }
      else if (a.fieldType === 'Ch') { kind = 'choice'; value = Array.isArray(value) ? value[0] ?? '' : value ?? ''; }
      if (!kind) continue;
      a._kind = kind;
      if (!state.fields.has(a.fieldName)) {
        state.fields.set(a.fieldName, { kind, value, dirty: false, els: [] });
      } else if (kind === 'radio' && value && !state.fields.get(a.fieldName).value) {
        state.fields.get(a.fieldName).value = value;
      }
    }
  }
}

/* =================== rendering (pigro) =================== */
let gen = 0, pageIO = null, thumbIO = null;

function renderAll() {
  gen++;
  pageIO?.disconnect();
  state.pages.forEach((p) => p.task?.cancel());
  const s = state.scale;
  const box = $('#pages');
  box.innerHTML = '';
  for (const f of state.fields.values()) f.els = [];
  $('#zoomLabel').textContent = Math.round(s * 100) + '%';

  pageIO = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) renderPage(state.pages[+e.target.dataset.index]);
  }, { root: viewer, rootMargin: '900px 0px' });

  state.pages.forEach((p, i) => {
    const vp = p.page.getViewport({ scale: s });
    const el = document.createElement('div');
    el.className = 'page';
    el.style.width = vp.width + 'px';
    el.style.height = vp.height + 'px';
    el.dataset.index = i;
    const canvas = document.createElement('canvas');
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const num = document.createElement('div');
    num.className = 'page-num';
    num.textContent = `${i + 1} / ${state.pages.length}`;
    el.append(canvas, overlay, num);
    box.append(el);
    Object.assign(p, { el, overlay, canvas, vp, renderGen: -1 });
    buildFields(p, vp);
    pageIO.observe(el);
  });
  state.objects.forEach(drawObject);
  positionObjbar();
}

async function renderPage(p) {
  const myGen = gen;
  if (!p || p.renderGen === myGen) return;
  p.renderGen = myGen;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  p.canvas.width = Math.floor(p.vp.width * dpr);
  p.canvas.height = Math.floor(p.vp.height * dpr);
  try {
    p.task = p.page.render({
      canvasContext: p.canvas.getContext('2d'),
      viewport: p.vp,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
      annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS, // i campi modulo li disegniamo noi in HTML
    });
    await p.task.promise;
    if (myGen === gen) p.el.classList.add('rendered');
  } catch (e) {
    if (e?.name !== 'RenderingCancelledException') console.warn(e);
  }
}

function buildThumbs() {
  const box = $('#thumbs');
  box.innerHTML = '';
  thumbIO?.disconnect();
  thumbIO = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) renderThumb(state.pages[+e.target.dataset.index]);
  }, { root: box, rootMargin: '400px 0px' });
  state.pages.forEach((p, i) => {
    const b = document.createElement('button');
    b.className = 'thumb';
    b.dataset.index = i;
    b.title = `Pagina ${i + 1}`;
    const c = document.createElement('canvas');
    const w = 260;
    c.width = w;
    c.height = Math.round(w * p.vp1.height / p.vp1.width);
    const label = document.createElement('span');
    label.className = 'thumb-label';
    label.innerHTML = `<span class="dot"></span>${i + 1}`;
    b.append(c, label);
    b.addEventListener('click', () => scrollToPage(i));
    box.append(b);
    Object.assign(p, { thumb: b, thumbCanvas: c, thumbDone: false });
    thumbIO.observe(b);
  });
  updateThumbDots();
}

async function renderThumb(p) {
  if (!p || p.thumbDone) return;
  p.thumbDone = true;
  const vp = p.page.getViewport({ scale: p.thumbCanvas.width / p.vp1.width });
  try {
    await p.page.render({ canvasContext: p.thumbCanvas.getContext('2d'), viewport: vp }).promise;
  } catch (e) { console.warn(e); }
}

function updateThumbDots() {
  const used = new Set(state.objects.map((o) => o.page));
  state.pages.forEach((p, i) => p.thumb?.classList.toggle('has-objs', used.has(i)));
}

function scrollToPage(i) {
  const p = state.pages[i];
  if (!p) return;
  viewer.scrollTo({ top: p.el.offsetTop - 18, behavior: 'smooth' });
}

function updateCurrentPage() {
  if (!state.pages.length) return;
  const vr = viewer.getBoundingClientRect();
  const mid = vr.top + vr.height * 0.4;
  let cur = 0;
  for (let i = 0; i < state.pages.length; i++) {
    if (state.pages[i].el.getBoundingClientRect().top <= mid) cur = i; else break;
  }
  if (cur !== state.currentPage || !$('#pagePill').dataset.init) {
    state.pages[state.currentPage]?.thumb?.classList.remove('current');
    state.currentPage = cur;
    const t = state.pages[cur].thumb;
    if (t) { t.classList.add('current'); t.scrollIntoView({ block: 'nearest' }); }
    $('#pagePill').dataset.init = 1;
  }
  $('#pagePill').textContent = `${cur + 1} / ${state.pages.length}`;
}

/* =================== campi modulo =================== */
function buildFields(p, vp) {
  for (const a of p.annots) {
    if (!a._kind) continue;
    const f = state.fields.get(a.fieldName);
    const [x1, y1, x2, y2] = vp.convertToViewportRectangle(a.rect);
    const left = Math.min(x1, x2), top = Math.min(y1, y2);
    const w = Math.abs(x2 - x1), h = Math.abs(y2 - y1);
    let el;
    if (a._kind === 'text') {
      el = document.createElement(a.multiLine ? 'textarea' : 'input');
      if (!a.multiLine) el.type = 'text';
      el.value = f.value;
      if (a.maxLen) el.maxLength = a.maxLen;
      const fs = a.textSize && a.textSize > 0 ? a.textSize * state.scale
        : Math.max(8, Math.min(h * (a.multiLine ? 0.45 : 0.7), 12 * state.scale));
      el.style.fontSize = Math.min(fs, h * 0.95) + 'px';
      if (a.textAlignment === 1) el.style.textAlign = 'center';
      if (a.textAlignment === 2) el.style.textAlign = 'right';
      el.addEventListener('input', () => setField(a.fieldName, el.value, el));
    } else if (a._kind === 'check') {
      el = document.createElement('input');
      el.type = 'checkbox';
      el.checked = !!f.value;
      el.addEventListener('change', () => setField(a.fieldName, el.checked, el));
    } else if (a._kind === 'radio') {
      el = document.createElement('input');
      el.type = 'radio';
      el.name = 'rf_' + a.fieldName;
      el.value = a.buttonValue;
      el.checked = f.value != null && f.value === a.buttonValue;
      el.addEventListener('change', () => el.checked && setField(a.fieldName, a.buttonValue, el));
    } else {
      el = document.createElement('select');
      el.append(new Option('', ''));
      for (const o of a.options || []) el.append(new Option(o.displayValue, o.exportValue));
      el.value = f.value;
      el.style.fontSize = Math.max(8, Math.min(h * 0.7, 12 * state.scale)) + 'px';
      el.addEventListener('change', () => setField(a.fieldName, el.value, el));
    }
    el.className = 'field';
    el.title = a.alternativeText || a.fieldName;
    if (a.readOnly) el.disabled = true;
    Object.assign(el.style, { left: left + 'px', top: top + 'px', width: w + 'px', height: h + 'px' });
    p.overlay.append(el);
    f.els.push({ el, a });
  }
}

function setField(name, value, source) {
  const f = state.fields.get(name);
  f.value = value;
  f.dirty = true;
  for (const { el, a } of f.els) {
    if (el === source) continue;
    if (f.kind === 'text' || f.kind === 'choice') el.value = value;
    else if (f.kind === 'check') el.checked = value;
    else if (f.kind === 'radio') el.checked = a.buttonValue === value;
  }
}

/* =================== annulla / ripeti =================== */
const plain = (o) => { const { el, ...rest } = o; return rest; };

function snapshot() {
  const snap = JSON.stringify(state.objects.map(plain));
  if (snap === state.history[state.hIndex]) return;
  state.history = state.history.slice(0, state.hIndex + 1);
  state.history.push(snap);
  if (state.history.length > 120) state.history.shift();
  state.hIndex = state.history.length - 1;
  updateUndo();
  updateThumbDots();
}

function restore(i) {
  if (i < 0 || i >= state.history.length) return;
  const selId = state.selected?.id;
  state.objects.forEach((o) => o.el?.remove());
  state.selected = null;
  state.hIndex = i;
  state.objects = JSON.parse(state.history[i]);
  nextId = Math.max(nextId, ...state.objects.map((o) => o.id + 1));
  state.objects.forEach(drawObject);
  select(state.objects.find((o) => o.id === selId) || null);
  updateUndo();
  updateThumbDots();
}

function updateUndo() {
  $('#undoBtn').disabled = state.hIndex <= 0;
  $('#redoBtn').disabled = state.hIndex >= state.history.length - 1;
}

const undo = () => { finishEditing(); restore(state.hIndex - 1); };
const redo = () => { finishEditing(); restore(state.hIndex + 1); };

/* =================== oggetti (firme, testi, spunte) =================== */
function drawObject(o) {
  const p = state.pages[o.page];
  if (!p || !p.overlay) return;
  o.el?.remove();
  const el = document.createElement('div');
  el.className = 'obj ' + o.type;
  el.dataset.id = o.id;
  if (o.type === 'image') {
    const img = document.createElement('img');
    img.src = o.src;
    img.draggable = false;
    img.alt = '';
    el.append(img);
  } else {
    const c = document.createElement('div');
    c.className = 'content';
    c.textContent = o.text;
    el.append(c);
    c.addEventListener('input', () => {
      o.text = c.innerText.replace(/\n$/, '');
      measureText(o);
      positionObjbar();
    });
    c.addEventListener('blur', () => stopEditing(o));
  }
  const rs = document.createElement('div');
  rs.className = 'handle resize';
  rs.title = 'Ridimensiona';
  el.append(rs);
  o.el = el;
  layoutObject(o);
  p.overlay.append(el);
  if (state.selected === o) el.classList.add('selected');
  rs.addEventListener('pointerdown', (e) => startResize(e, o));
  el.addEventListener('pointerdown', (e) => startDrag(e, o));
}

function layoutObject(o) {
  const s = state.scale, el = o.el;
  if (!el) return;
  el.style.left = o.x * s + 'px';
  el.style.top = o.y * s + 'px';
  if (o.type === 'image') {
    el.style.width = o.w * s + 'px';
    el.style.height = o.h * s + 'px';
  } else {
    el.style.fontSize = o.size * s + 'px';
    el.style.color = o.color;
    el.style.padding = TEXT_PAD * s + 'px';
  }
  if (state.selected === o) positionObjbar();
}

function measureText(o) {
  if (!o.el) return;
  const r = o.el.getBoundingClientRect();
  o.w = r.width / state.scale;
  o.h = r.height / state.scale;
}

function select(o) {
  const prev = state.selected;
  if (prev && prev !== o) {
    prev.el?.classList.remove('selected');
    if (prev.type === 'text') stopEditing(prev);
  }
  state.selected = o;
  o?.el?.classList.add('selected');
  const bar = $('#objbar');
  if (!o) { bar.hidden = true; return; }
  bar.classList.toggle('t-text', o.type === 'text');
  bar.classList.toggle('t-image', o.type === 'image' && !o.mark);
  bar.classList.toggle('t-mark', !!o.mark);
  $$('#objbar .swatch').forEach((s) => s.classList.toggle('active', s.dataset.color === o.color));
  $('#allPagesBtn').hidden = state.pages.length < 2;
  bar.hidden = false;
  let first = true;
  $$('#objbar .ob-group').forEach((g) => {
    const vis = getComputedStyle(g).display !== 'none';
    g.classList.toggle('first', vis && first);
    if (vis) first = false;
  });
  positionObjbar();
}

function positionObjbar() {
  const bar = $('#objbar'), o = state.selected;
  if (!o || !o.el || bar.hidden) return;
  const r = o.el.getBoundingClientRect();
  const vr = viewer.getBoundingClientRect();
  if (r.bottom < vr.top || r.top > vr.bottom) { bar.style.visibility = 'hidden'; return; }
  bar.style.visibility = '';
  const bw = bar.offsetWidth, bh = bar.offsetHeight;
  let top = r.top - bh - 14;
  if (top < vr.top + 6) top = r.bottom + 22;
  const left = clamp(r.left + r.width / 2 - bw / 2, 8, innerWidth - bw - 8);
  bar.style.left = left + 'px';
  bar.style.top = clamp(top, vr.top + 6, innerHeight - bh - 8) + 'px';
}

function deleteObject(o, record = true) {
  o.el?.remove();
  state.objects = state.objects.filter((x) => x !== o);
  if (state.selected === o) select(null);
  if (record) snapshot();
}

function addObject(o, { selectIt = true, record = true } = {}) {
  o.id = nextId++;
  state.objects.push(o);
  drawObject(o);
  if (o.type === 'text') measureText(o);
  if (selectIt) select(o);
  o.el?.classList.add('flash');
  if (record) snapshot();
  return o;
}

function startEditing(o) {
  const c = o.el.querySelector('.content');
  o.el.classList.add('editing');
  c.contentEditable = 'plaintext-only';
  if (c.contentEditable !== 'plaintext-only') c.contentEditable = 'true';
  c.focus();
  const r = document.createRange();
  r.selectNodeContents(c);
  r.collapse(false);
  const sel = getSelection();
  sel.removeAllRanges(); sel.addRange(r);
}

function stopEditing(o) {
  if (!o.el || !o.el.classList.contains('editing')) return;
  const c = o.el.querySelector('.content');
  c.contentEditable = 'false';
  o.el.classList.remove('editing');
  o.text = c.innerText.replace(/\n$/, '');
  if (!o.text.trim()) { deleteObject(o); return; }
  measureText(o);
  snapshot();
}

const finishEditing = () => { if (state.selected?.type === 'text') stopEditing(state.selected); };

/* Punto in cui inserire un nuovo oggetto: centro della parte visibile della pagina attiva. */
function insertionPoint(w, h) {
  const vr = viewer.getBoundingClientRect();
  const visible = (i) => {
    const r = state.pages[i].el.getBoundingClientRect();
    return Math.max(0, Math.min(r.bottom, vr.bottom) - Math.max(r.top, vr.top));
  };
  const idx = visible(state.activePage) > 60 ? state.activePage : state.currentPage;
  const p = state.pages[idx];
  const r = p.el.getBoundingClientRect();
  const s = state.scale;
  const cy = (Math.max(r.top, vr.top) + Math.min(r.bottom, vr.bottom)) / 2;
  const x = clamp((r.width / s - w) / 2, 0, p.vp1.width - w);
  const y = clamp((cy - r.top) / s - h / 2, 0, p.vp1.height - h);
  return { page: idx, x, y };
}

function insertImage(png, { pos } = {}) {
  if (!state.pdf) { toast('Prima apri un PDF', { type: 'info' }); return; }
  const w = Math.min(170, png.w), h = (w * png.h) / png.w;
  const at = pos || insertionPoint(w, h);
  return addObject({ type: 'image', ...at, w, h, src: png.src });
}

function insertText(page, x, y, text = '') {
  const o = addObject({ type: 'text', page, x, y, w: 10, h: 10, text, size: 11, color: state.color }, { record: !!text });
  if (!text) startEditing(o);
  return o;
}

function insertMark(kind, page, cx, cy) {
  const s = MARK_SIZE;
  addObject({ type: 'image', mark: kind, color: state.color, page, x: cx - s / 2, y: cy - s / 2, w: s, h: s, src: makeMark(kind, state.color) });
}

function duplicate(o) {
  if (!o) return;
  finishEditing();
  const p = state.pages[o.page];
  const c = { ...plain(o), x: clamp(o.x + 12, 0, p.vp1.width - o.w), y: clamp(o.y + 12, 0, p.vp1.height - o.h) };
  delete c.id;
  addObject(c);
}

function copyToAllPages(o) {
  if (!o) return;
  finishEditing();
  let n = 0;
  state.pages.forEach((p, i) => {
    if (i === o.page) return;
    const c = { ...plain(o), page: i, x: clamp(o.x, 0, Math.max(0, p.vp1.width - o.w)), y: clamp(o.y, 0, Math.max(0, p.vp1.height - o.h)) };
    delete c.id;
    addObject(c, { selectIt: false, record: false });
    n++;
  });
  snapshot();
  toast(`Copiato su altre ${n} pagine`);
}

function setColor(color) {
  state.color = color;
  const o = state.selected;
  if (!o) return;
  if (o.type === 'text') { o.color = color; layoutObject(o); }
  else if (o.mark) { o.color = color; o.src = makeMark(o.mark, color); o.el.querySelector('img').src = o.src; }
  else return;
  $$('#objbar .swatch').forEach((s) => s.classList.toggle('active', s.dataset.color === color));
  snapshot();
}

/* =================== modalità "posiziona" =================== */
const PLACE_HINTS = {
  text: 'Clicca sulla pagina dove vuoi scrivere',
  check: 'Clicca per mettere le spunte · Esc per finire',
  cross: 'Clicca per mettere le croci · Esc per finire',
  date: 'Clicca dove vuoi la data di oggi',
};

function setPlacing(kind) {
  state.placing = kind;
  $$('[data-place]').forEach((b) => b.classList.toggle('on', b.dataset.place === kind));
  document.body.classList.toggle('placing', !!kind);
  ['text', 'check', 'cross', 'date'].forEach((k) => document.body.classList.toggle('place-' + k, k === kind));
  const hint = $('#placeHint');
  hint.hidden = !kind;
  if (kind) hint.textContent = PLACE_HINTS[kind];
}

function placeAt(pageIdx, px, py) {
  const kind = state.placing;
  if (kind === 'text' || kind === 'date') {
    const size = 11;
    const x = px - TEXT_PAD, y = py - TEXT_PAD - size * 0.6;
    if (kind === 'date') { const o = insertText(pageIdx, x, y, today()); select(o); }
    else insertText(pageIdx, x, y);
    setPlacing(null);
  } else {
    insertMark(kind, pageIdx, px, py);
  }
}

/* =================== trascinamento / pinch / ridimensionamento =================== */
/* Un dito (o il mouse) sposta l'oggetto; due dita lo ridimensionano.
 * Il secondo dito può anche cadere fuori dall'oggetto: viene agganciato al gesto in corso. */
let gesture = null;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function beginDragFrom(g, pt) {
  g.mode = 'drag';
  g.sx = pt.x; g.sy = pt.y; g.ox = g.o.x; g.oy = g.o.y;
}

function beginPinch(g) {
  const [a, b] = [...g.pointers.values()];
  const o = g.o;
  g.mode = 'pinch';
  g.moved = true;
  g.d0 = Math.max(10, dist(a, b));
  g.w0 = o.w; g.h0 = o.h; g.size0 = o.size;
  g.cx = o.x + o.w / 2; g.cy = o.y + o.h / 2;
}

function addGesturePointer(e) {
  const g = gesture;
  g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { g.o.el.setPointerCapture(e.pointerId); } catch {}
  if (g.pointers.size === 2) beginPinch(g);
}

function startDrag(e, o) {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (o.el.classList.contains('editing')) return; // si sta scrivendo: lascia lavorare il cursore
  e.preventDefault();
  e.stopPropagation();
  if (gesture && gesture.o === o) { addGesturePointer(e); return; }
  if (gesture) return;

  const g = gesture = { o, pointers: new Map(), moved: false, wasSelected: state.selected === o };
  select(o);
  state.activePage = o.page;
  const s = state.scale, p = state.pages[o.page];
  g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  beginDragFrom(g, g.pointers.get(e.pointerId));
  o.el.setPointerCapture(e.pointerId);

  const move = (ev) => {
    if (!g.pointers.has(ev.pointerId)) return;
    g.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (g.mode === 'drag') {
      const dx = (ev.clientX - g.sx) / s, dy = (ev.clientY - g.sy) / s;
      if (Math.abs(dx) + Math.abs(dy) > 3 / s) g.moved = true;
      o.x = clamp(g.ox + dx, -o.w * 0.5, p.vp1.width - o.w * 0.5);
      o.y = clamp(g.oy + dy, -o.h * 0.5, p.vp1.height - o.h * 0.5);
      layoutObject(o);
    } else {
      const [a, b] = [...g.pointers.values()];
      const k = clamp(dist(a, b) / g.d0, 0.1, 10);
      if (o.type === 'image') {
        o.w = Math.max(6, g.w0 * k); o.h = o.w * g.h0 / g.w0;
      } else {
        o.size = clamp(g.size0 * k, 4, 120);
        layoutObject(o); measureText(o);
      }
      o.x = g.cx - o.w / 2; o.y = g.cy - o.h / 2;
      layoutObject(o);
    }
  };
  const up = (ev) => {
    if (!g.pointers.delete(ev.pointerId)) return;
    if (g.pointers.size === 1) { beginDragFrom(g, [...g.pointers.values()][0]); return; }
    if (g.pointers.size > 0) return;
    o.el.removeEventListener('pointermove', move);
    o.el.removeEventListener('pointerup', up);
    o.el.removeEventListener('pointercancel', up);
    gesture = null;
    if (g.moved) snapshot();
    else if (o.type === 'text' && g.wasSelected) startEditing(o);
  };
  o.el.addEventListener('pointermove', move);
  o.el.addEventListener('pointerup', up);
  o.el.addEventListener('pointercancel', up);
}

function startResize(e, o) {
  e.preventDefault();
  e.stopPropagation();
  finishEditing();
  select(o);
  const s = state.scale;
  const sx = e.clientX, w0 = o.w, h0 = o.h, size0 = o.size;
  const t = e.currentTarget;
  t.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const k = Math.max(0.1, (w0 + (ev.clientX - sx) / s) / w0);
    if (o.type === 'image') { o.w = Math.max(6, w0 * k); o.h = o.w * h0 / w0; }
    else o.size = clamp(size0 * k, 4, 120);
    layoutObject(o);
    if (o.type === 'text') { measureText(o); positionObjbar(); }
  };
  const up = () => {
    t.removeEventListener('pointermove', move);
    t.removeEventListener('pointerup', up);
    t.removeEventListener('pointercancel', up);
    snapshot();
  };
  t.addEventListener('pointermove', move);
  t.addEventListener('pointerup', up);
  t.addEventListener('pointercancel', up);
}

/* =================== zoom =================== */
function zoomTo(scale, anchorY) {
  scale = clamp(scale, 0.3, 4);
  if (Math.abs(scale - state.scale) < 0.001) return;
  const ay = anchorY ?? viewer.clientHeight / 2;
  const rel = (viewer.scrollTop + ay) / Math.max(1, viewer.scrollHeight);
  finishEditing();
  state.scale = scale;
  renderAll();
  viewer.scrollTop = rel * viewer.scrollHeight - ay;
  updateCurrentPage();
}

/* =================== esportazione =================== */
function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return PDFLib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

function safeText(font, text) {
  // Helvetica standard copre solo WinAnsi: sostituisce i caratteri non disegnabili.
  let out = '';
  for (const ch of text) {
    try { font.encodeText(ch); out += ch; } catch { out += '?'; }
  }
  return out;
}

async function buildPdf() {
  const { PDFDocument, StandardFonts, degrees } = PDFLib;
  const doc = await PDFDocument.load(state.bytes, { ignoreEncryption: true });
  const flatten = $('#flatten').checked;

  // 1) campi modulo
  const dirty = [...state.fields].filter(([, f]) => f.dirty);
  let form = null;
  if (dirty.length || flatten) {
    try { form = doc.getForm(); } catch (e) { console.warn(e); }
  }
  if (form) {
    for (const [name, f] of dirty) {
      try {
        const fld = form.getField(name);
        if (fld instanceof PDFLib.PDFTextField) fld.setText(f.value || undefined);
        else if (fld instanceof PDFLib.PDFCheckBox) f.value ? fld.check() : fld.uncheck();
        else if (fld instanceof PDFLib.PDFRadioGroup) { if (f.value) fld.select(f.value); else fld.clear(); }
        else if (fld instanceof PDFLib.PDFDropdown || fld instanceof PDFLib.PDFOptionList) {
          if (!f.value) fld.clear();
          else {
            const opts = fld.getOptions();
            const ann = f.els[0]?.a;
            const disp = ann?.options?.find((o) => o.exportValue === f.value)?.displayValue;
            fld.select(opts.includes(f.value) ? f.value : disp ?? f.value);
          }
        }
      } catch (e) { console.warn('Campo non impostato:', name, e); }
    }
  }

  // 2) testi e immagini
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const imgCache = new Map();
  const pages = doc.getPages();
  for (const o of state.objects) {
    const pg = pages[o.page];
    const vp1 = state.pages[o.page].vp1;
    const rot = degrees(((vp1.rotation % 360) + 360) % 360);
    if (o.type === 'image') {
      let img = imgCache.get(o.src);
      if (!img) { img = await doc.embedPng(o.src); imgCache.set(o.src, img); }
      const [x, y] = vp1.convertToPdfPoint(o.x, o.y + o.h);
      pg.drawImage(img, { x, y, width: o.w, height: o.h, rotate: rot });
    } else {
      o.text.split('\n').forEach((line, i) => {
        if (!line) return;
        const by = o.y + TEXT_PAD + o.size * (BASELINE + i * LINE_H);
        const [x, y] = vp1.convertToPdfPoint(o.x + TEXT_PAD, by);
        pg.drawText(safeText(font, line), { x, y, size: o.size, font, color: hexToRgb(o.color), rotate: rot });
      });
    }
  }

  // 3) appiattimento e salvataggio
  let flattened = false;
  if (form && flatten) {
    try { form.flatten(); flattened = true; }
    catch (e) { console.warn(e); toast('Non sono riuscito ad appiattire i campi: restano modificabili', { type: 'err' }); }
  }
  if (flattened) {
    // pdf-lib può lasciare nelle pagine riferimenti ai widget eliminati: li togliamo
    const { PDFName, PDFArray, PDFRef } = PDFLib;
    for (const pg of doc.getPages()) {
      const annots = pg.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      if (!annots) continue;
      for (let i = annots.size() - 1; i >= 0; i--) {
        const r = annots.get(i);
        if (r instanceof PDFRef && !doc.context.lookup(r)) annots.remove(i);
      }
      if (annots.size() === 0) pg.node.delete(PDFName.of('Annots'));
    }
  }
  try {
    return await doc.save();
  } catch (e) {
    console.warn('save con updateFieldAppearances fallito, riprovo', e);
    try { form?.acroForm.dict.set(PDFLib.PDFName.of('NeedAppearances'), PDFLib.PDFBool.True); } catch {}
    return await doc.save({ updateFieldAppearances: false });
  }
}

async function download() {
  if (!state.pdf) return;
  finishEditing();
  const btn = $('#downloadBtn');
  btn.disabled = true;
  try {
    const out = await buildPdf();
    const blob = new Blob([out], { type: 'application/pdf' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    let name = $('#outName').value.trim() || state.fileName.replace(/\.pdf$/i, '') + '_compilato';
    if (!/\.pdf$/i.test(name)) name += '.pdf';
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    state.saved = state.hIndex;
    toast('PDF scaricato: ' + name);
  } catch (e) {
    console.error(e);
    toast('Errore durante la creazione del PDF: ' + (e.message || e), { type: 'err', ms: 5000 });
  } finally {
    btn.disabled = false;
  }
}

/* =================== le mie firme =================== */
function getSigs() {
  try {
    let list = JSON.parse(localStorage.getItem(SIGS_KEY) || 'null');
    if (!list) {
      const old = JSON.parse(localStorage.getItem(OLD_SIG_KEY) || 'null');
      list = old ? [{ id: Date.now(), ...old }] : [];
    }
    return list;
  } catch { return []; }
}

function setSigs(list) {
  localStorage.setItem(SIGS_KEY, JSON.stringify(list));
  localStorage.removeItem(OLD_SIG_KEY);
}

function addSig({ src, w, h }) {
  const list = getSigs().filter((s) => s.src !== src);
  list.unshift({ id: Date.now(), src, w, h });
  try {
    setSigs(list.slice(0, 12));
    return true;
  } catch {
    toast('Spazio del browser esaurito: elimina qualche firma salvata', { type: 'err' });
    return false;
  }
}

function renderSigList() {
  const box = $('#sigList');
  box.innerHTML = '';
  for (const s of getSigs()) {
    const item = document.createElement('div');
    item.className = 'sig-item';
    item.title = 'Inserisci questa firma';
    const img = document.createElement('img');
    img.src = s.src; img.alt = 'Firma salvata';
    const del = document.createElement('button');
    del.className = 'sig-del';
    del.title = 'Elimina questa firma';
    del.innerHTML = icon('x');
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      setSigs(getSigs().filter((x) => x.id !== s.id));
      renderSigList();
    });
    item.append(img, del);
    item.addEventListener('click', () => {
      closePopovers();
      const at = insertionPoint(s.w, s.h);
      addObject({ type: 'image', ...at, w: s.w, h: s.h, src: s.src });
    });
    box.append(item);
  }
}

/* =================== popover =================== */
function openPopover(pop, anchor) {
  const wasOpen = !pop.hidden;
  closePopovers();
  if (wasOpen) return;
  pop.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight;
  const left = clamp(r.right - w > 8 && r.left + w > innerWidth - 8 ? r.right - w : r.left, 8, innerWidth - w - 8);
  let top = r.bottom + 8;
  if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 8);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
  anchor.setAttribute('aria-expanded', 'true');
}

function closePopovers() {
  $$('.popover').forEach((p) => (p.hidden = true));
  $$('[aria-expanded]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
}

/* =================== firma disegnata =================== */
function setupSigPad() {
  const dlg = $('#sigDialog'), pad = $('#sigPad'), ctx = pad.getContext('2d');
  let drawing = false, pts = [], empty = true, ink = '#10194d';
  const pos = (e) => {
    const r = pad.getBoundingClientRect();
    return { x: (e.clientX - r.left) * pad.width / r.width, y: (e.clientY - r.top) * pad.height / r.height, t: performance.now() };
  };
  const clear = () => { ctx.clearRect(0, 0, pad.width, pad.height); empty = true; $('#padPh').classList.remove('hide'); };
  let width = 5;
  pad.addEventListener('pointerdown', (e) => {
    drawing = true;
    pad.setPointerCapture(e.pointerId);
    const p = pos(e);
    pts = [p, p];
    width = 5;
    ctx.fillStyle = ink;
    ctx.beginPath(); ctx.arc(p.x, p.y, 2.6, 0, Math.PI * 2); ctx.fill();
    empty = false;
    $('#padPh').classList.add('hide');
  });
  pad.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    for (const ev of (e.getCoalescedEvents ? e.getCoalescedEvents() : [e])) {
      const p = pos(ev);
      const [a, b] = pts.slice(-2);
      // tratto più sottile quando si va veloci, come una penna vera
      const v = Math.hypot(p.x - b.x, p.y - b.y) / Math.max(1, p.t - b.t);
      width = width * 0.7 + clamp(7.5 - v * 1.6, 2.4, 7.5) * 0.3;
      const m1 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const m2 = { x: (b.x + p.x) / 2, y: (b.y + p.y) / 2 };
      ctx.strokeStyle = ink; ctx.lineWidth = width; ctx.lineCap = ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(m1.x, m1.y); ctx.quadraticCurveTo(b.x, b.y, m2.x, m2.y); ctx.stroke();
      pts.push(p);
    }
  });
  const end = () => (drawing = false);
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
  $$('#sigDialog .ink .swatch').forEach((s) => s.addEventListener('click', () => {
    ink = s.dataset.ink;
    $$('#sigDialog .ink .swatch').forEach((x) => x.classList.toggle('active', x === s));
  }));
  $('#drawSig').addEventListener('click', () => { closePopovers(); clear(); dlg.showModal(); });
  onTap($('#sigClear'), clear);
  onTap($('#sigCancel'), () => dlg.close());
  onTap($('#sigUse'), () => {
    if (empty) { dlg.close(); return; }
    const png = trimCanvas(pad);
    dlg.close();
    const o = insertImage(png);
    if (o && $('#sigRemember').checked && addSig({ src: o.src, w: o.w, h: o.h })) {
      renderSigList();
      toast('Firma inserita e salvata tra le tue firme');
    } else if (o) toast('Firma inserita');
  });
}

/* Su touch, dopo aver disegnato col dito alcuni browser perdono il primo "click":
 * il pulsante risponde quindi già al tocco (pointerup), senza eseguire due volte. */
function onTap(el, fn) {
  let downOnMe = false, last = 0;
  const run = () => { const now = Date.now(); if (now - last < 700) return; last = now; fn(); };
  el.addEventListener('pointerdown', (e) => { downOnMe = e.pointerType !== 'mouse'; });
  el.addEventListener('pointerup', (e) => { if (downOnMe && e.pointerType !== 'mouse') { downOnMe = false; run(); } });
  el.addEventListener('click', (e) => { e.preventDefault(); run(); });
}

/* =================== eventi =================== */
function bind() {
  const onFile = (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (files.length > 1) { location.hash = '#unisci'; toolsDrop(files); return; }
    if (files[0]) openPdf(files[0]);
  };
  $('#fileInput').addEventListener('change', onFile);
  $('#fileInput2').addEventListener('change', onFile);

  $('#imgInput').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    closePopovers();
    if (f) { insertImage(await toPng(f)); toast('Immagine inserita: se ha lo sfondo bianco premi "Trasparente"', { type: 'info', ms: 4000 }); }
  });

  // tema
  $('#themeBtn').addEventListener('click', () => {
    const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    localStorage.setItem(THEME_KEY, t);
  });

  // strumenti di posizionamento
  $$('[data-place]').forEach((b) => b.addEventListener('click', () => {
    finishEditing();
    setPlacing(state.placing === b.dataset.place ? null : b.dataset.place);
  }));

  // menu
  $('#sigMenuBtn').addEventListener('click', (e) => { e.stopPropagation(); renderSigList(); openPopover($('#sigMenu'), e.currentTarget); });
  $('#dlMenuBtn').addEventListener('click', (e) => { e.stopPropagation(); openPopover($('#dlMenu'), e.currentTarget); });
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.popover, #sigMenuBtn, #dlMenuBtn, #mergeMenuBtn, #imgOptsBtn')) closePopovers();
  });

  // Ctrl+V: immagini (firma) o testo
  document.addEventListener('paste', async (e) => {
    if (document.body.dataset.mode !== 'edit') return;
    const items = [...(e.clipboardData?.items || [])];
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    if (imgItem) {
      e.preventDefault();
      const blob = imgItem.getAsFile();
      if (blob && insertImage(await toPng(blob))) toast('Firma incollata: trascinala dove serve', { type: 'ok' });
      return;
    }
    if (isEditable(document.activeElement)) return; // incolla normale dentro campi/testi
    const text = e.clipboardData?.getData('text/plain');
    if (text && state.pdf) {
      e.preventDefault();
      const pos = insertionPoint(100, 14);
      const o = insertText(pos.page, pos.x, pos.y, text.replace(/\r\n?/g, '\n'));
      select(o);
    }
  });

  // clic sulle pagine: posiziona, deseleziona
  $('#pages').addEventListener('pointerdown', (e) => {
    // secondo dito fuori dalla firma mentre la si tiene: diventa un pinch su di essa
    if (gesture && gesture.pointers.size === 1 && e.pointerType === 'touch' && !e.target.closest('.obj')) {
      e.preventDefault();
      addGesturePointer(e);
      return;
    }
    const pageEl = e.target.closest('.page');
    if (pageEl) state.activePage = +pageEl.dataset.index;
    if (e.target.closest('.obj') || e.target.closest('.field')) return;
    if (state.placing && pageEl) {
      e.preventDefault();
      const r = pageEl.getBoundingClientRect(), s = state.scale;
      placeAt(+pageEl.dataset.index, (e.clientX - r.left) / s, (e.clientY - r.top) / s);
      return;
    }
    select(null);
  });

  // barra contestuale: non deve rubare il focus al testo in modifica
  $('#objbar').addEventListener('pointerdown', (e) => { if (!e.target.closest('input')) e.preventDefault(); });
  $$('#objbar .swatch').forEach((s) => s.addEventListener('click', () => setColor(s.dataset.color)));
  const fontStep = (d) => {
    const o = state.selected;
    if (o?.type !== 'text') return;
    o.size = clamp(o.size + d, 4, 120);
    layoutObject(o); measureText(o); positionObjbar();
    snapshot();
  };
  $('#fontDown').addEventListener('click', () => fontStep(-1));
  $('#fontUp').addEventListener('click', () => fontStep(1));
  $('#dupBtn').addEventListener('click', () => duplicate(state.selected));
  $('#allPagesBtn').addEventListener('click', () => copyToAllPages(state.selected));
  $('#delBtn').addEventListener('click', () => state.selected && deleteObject(state.selected));
  $('#saveSig').addEventListener('click', () => {
    const o = state.selected;
    if (o?.type !== 'image') return;
    if (addSig({ src: o.src, w: o.w, h: o.h })) toast('Salvata tra le tue firme ★');
  });
  $('#removeBg').addEventListener('click', async () => {
    const o = state.selected;
    if (o?.type !== 'image') return;
    const png = await removeWhite(o.src);
    const k = o.w / (o.el.querySelector('img').naturalWidth || png.w);
    o.src = png.src; o.w = png.w * k; o.h = png.h * k;
    drawObject(o);
    positionObjbar();
    snapshot();
    toast('Sfondo reso trasparente');
  });

  // annulla / ripeti / zoom / scarica
  $('#undoBtn').addEventListener('click', undo);
  $('#redoBtn').addEventListener('click', redo);
  $('#zoomIn').addEventListener('click', () => zoomTo(state.scale * 1.2));
  $('#zoomOut').addEventListener('click', () => zoomTo(state.scale / 1.2));
  $('#zoomLabel').addEventListener('click', () => zoomTo(fitScale()));
  $('#downloadBtn').addEventListener('click', download);
  viewer.addEventListener('wheel', (e) => {
    if (!state.pdf || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const r = viewer.getBoundingClientRect();
    zoomTo(state.scale * Math.exp(-e.deltaY * 0.0025), e.clientY - r.top);
  }, { passive: false });

  let raf = 0;
  viewer.addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; updateCurrentPage(); positionObjbar(); });
  });
  window.addEventListener('resize', () => positionObjbar());

  // tastiera
  let nudgeT;
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const editing = isEditable(document.activeElement);
    const k = e.key.toLowerCase();
    if (k === 'escape' && document.body.dataset.mode !== 'edit') { closePopovers(); return; }
    if (document.body.dataset.mode !== 'edit') return;
    if (k === 'escape') {
      if ($('#sigDialog').open) return;
      finishEditing(); closePopovers(); setPlacing(null); select(null);
      return;
    }
    if (mod && k === 's') { e.preventDefault(); download(); return; }
    if (!state.pdf) return;
    if (mod && (k === '+' || k === '=')) { e.preventDefault(); zoomTo(state.scale * 1.2); return; }
    if (mod && k === '-') { e.preventDefault(); zoomTo(state.scale / 1.2); return; }
    if (mod && k === '0') { e.preventDefault(); zoomTo(fitScale()); return; }
    if (editing) return;
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); redo(); return; }
    if (mod && k === 'd') { e.preventDefault(); duplicate(state.selected); return; }
    if (mod || e.altKey) return;
    const o = state.selected;
    if ((k === 'delete' || k === 'backspace') && o) { e.preventDefault(); deleteObject(o); return; }
    if (o && k.startsWith('arrow')) {
      e.preventDefault();
      const d = e.shiftKey ? 10 : 1;
      if (k === 'arrowleft') o.x -= d; if (k === 'arrowright') o.x += d;
      if (k === 'arrowup') o.y -= d; if (k === 'arrowdown') o.y += d;
      layoutObject(o);
      clearTimeout(nudgeT); nudgeT = setTimeout(snapshot, 400);
      return;
    }
    if (o?.type === 'text' && k === 'enter') { e.preventDefault(); startEditing(o); return; }
    const tool = { t: 'text', v: 'check', x: 'cross', d: 'date' }[k];
    if (tool) setPlacing(state.placing === tool ? null : tool);
  });

  // trascina e rilascia: PDF da aprire o immagini da inserire
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; document.body.classList.add('dragover'); });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragover'); } });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragover');
    const files = [...e.dataTransfer.files];
    const f = files[0];
    if (!f) return;
    const isPdf = (x) => x.type === 'application/pdf' || /\.pdf$/i.test(x.name);
    if (document.body.dataset.mode !== 'edit') { toolsDrop(files); return; }
    // più file, o foto senza un PDF aperto: li mandiamo a "Unisci"
    if (files.length > 1 || (!state.pdf && !isPdf(f) && f.type.startsWith('image/'))) {
      location.hash = '#unisci';
      toolsDrop(files);
      return;
    }
    if (isPdf(f)) openPdf(f);
    else if (f.type.startsWith('image/')) {
      const pageEl = e.target.closest?.('.page');
      if (pageEl) state.activePage = +pageEl.dataset.index;
      insertImage(await toPng(f));
    } else toast('Formato non supportato: trascina un PDF o un\'immagine', { type: 'err' });
  });

  window.addEventListener('beforeunload', (e) => {
    const changed = state.hIndex > 0 && state.saved !== state.hIndex;
    if (changed || [...state.fields.values()].some((f) => f.dirty && state.saved === undefined)) {
      e.preventDefault(); e.returnValue = '';
    }
  });
}

bind();
setupSigPad();
