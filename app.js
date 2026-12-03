/* PDF Manager – compila e firma PDF nel browser.
 * pdf.js disegna le pagine, pdf-lib produce il PDF finale.
 * Le coordinate degli oggetti sono salvate in "unità pagina" (punti PDF a zoom 1),
 * così lo zoom non le altera. */
'use strict';

pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';

const SIG_KEY = 'pdfmanager.signature';
const TEXT_PAD = 2;          // padding del box di testo, in unità pagina
const LINE_H = 1.2;          // interlinea del testo
const BASELINE = 0.9465;     // posizione della baseline della 1a riga (Helvetica, line-height 1.2)

const $ = (s) => document.querySelector(s);
const state = {
  bytes: null,        // Uint8Array del PDF originale
  fileName: 'documento.pdf',
  pdf: null,          // documento pdf.js
  pages: [],          // { page, vp1, el, overlay, widgets }
  scale: 1,
  objects: [],        // { id, type, page, x, y, w, h, src | text,size,color }
  fields: new Map(),  // nome campo -> { kind, value, dirty, els: [] }
  selected: null,
  textMode: false,
  activePage: 0,
  textColor: '#000000',
};
let nextId = 1;

/* ---------------- utilità ---------------- */
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}
const isEditable = (el) =>
  el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) &&
  !(el.tagName === 'INPUT' && /^(checkbox|radio|file|color|button)$/.test(el.type));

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
  const img = await loadImage(src);
  const max = 2000;
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * k));
  c.height = Math.max(1, Math.round(img.naturalHeight * k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  if (typeof blobOrSrc !== 'string') URL.revokeObjectURL(src);
  return { src: c.toDataURL('image/png'), w: c.width, h: c.height };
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
    let a = lum >= hi ? 0 : lum <= lo ? 255 : Math.round(255 * (hi - lum) / (hi - lo));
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
  const m = 4;
  x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m);
  x1 = Math.min(width - 1, x1 + m); y1 = Math.min(height - 1, y1 + m);
  const o = document.createElement('canvas');
  o.width = x1 - x0 + 1; o.height = y1 - y0 + 1;
  o.getContext('2d').drawImage(c, x0, y0, o.width, o.height, 0, 0, o.width, o.height);
  return { src: o.toDataURL('image/png'), w: o.width, h: o.height };
}

/* ---------------- apertura PDF ---------------- */
async function openPdf(file) {
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    const pdf = await pdfjsLib.getDocument({ data: buf.slice() }).promise;
    state.bytes = buf;
    state.fileName = file.name || 'documento.pdf';
    state.pdf = pdf;
    state.objects = [];
    state.fields = new Map();
    state.selected = null;
    state.pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const annots = await page.getAnnotations({ intent: 'display' });
      state.pages.push({ page, vp1: page.getViewport({ scale: 1 }), annots });
    }
    collectFields();
    const maxW = Math.max(...state.pages.map((p) => p.vp1.width));
    const avail = $('#viewer').clientWidth - 40;
    state.scale = Math.max(0.5, Math.min(1.6, avail / maxW));
    document.body.classList.add('has-doc');
    document.title = state.fileName + ' – PDF Manager';
    await renderAll();
    $('#viewer').scrollTop = 0;
    const n = state.fields.size;
    toast(n ? `PDF aperto: ${n} campi compilabili trovati.` : 'PDF aperto. Usa "T Testo" o incolla la firma con Ctrl+V.');
  } catch (err) {
    console.error(err);
    toast(err && err.name === 'PasswordException'
      ? 'Questo PDF è protetto da password: non posso aprirlo.'
      : 'Non riesco ad aprire questo file come PDF.', 4000);
  }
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

/* ---------------- rendering ---------------- */
let renderToken = 0;
async function renderAll() {
  const token = ++renderToken;
  const s = state.scale;
  const dpr = window.devicePixelRatio || 1;
  const box = $('#pages');
  box.innerHTML = '';
  for (const f of state.fields.values()) f.els = [];
  $('#zoomLabel').textContent = Math.round(s * 100) + '%';

  state.pages.forEach((p, i) => {
    const vp = p.page.getViewport({ scale: s });
    const el = document.createElement('div');
    el.className = 'page';
    el.style.width = vp.width + 'px';
    el.style.height = vp.height + 'px';
    el.dataset.index = i;
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width * dpr);
    canvas.height = Math.floor(vp.height * dpr);
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const num = document.createElement('div');
    num.className = 'page-num';
    num.textContent = `${i + 1} / ${state.pages.length}`;
    el.append(canvas, overlay, num);
    box.append(el);
    p.el = el; p.overlay = overlay; p.canvas = canvas; p.vp = vp;
    buildFields(p, vp);
  });
  state.objects.forEach(drawObject);

  for (const p of state.pages) {
    if (token !== renderToken) return;
    const ctx = p.canvas.getContext('2d');
    await p.page.render({
      canvasContext: ctx,
      viewport: p.vp,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
      annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS, // i campi modulo li disegniamo noi in HTML
    }).promise;
  }
}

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
    } else if (a._kind === 'choice') {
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

/* ---------------- oggetti aggiunti (firme, testi) ---------------- */
function drawObject(o) {
  const p = state.pages[o.page];
  if (!p || !p.overlay) return;
  o.el?.remove();
  const s = state.scale;
  const el = document.createElement('div');
  el.className = 'obj ' + o.type;
  el.dataset.id = o.id;
  if (o.type === 'image') {
    const img = document.createElement('img');
    img.src = o.src;
    img.draggable = false;
    el.append(img);
  } else {
    const c = document.createElement('div');
    c.className = 'content';
    c.textContent = o.text;
    el.append(c);
    c.addEventListener('input', () => {
      o.text = c.innerText.replace(/\n$/, '');
      measureText(o);
    });
    c.addEventListener('blur', () => stopEditing(o));
  }
  const rs = document.createElement('div'); rs.className = 'handle resize'; rs.title = 'Ridimensiona';
  const del = document.createElement('div'); del.className = 'handle del'; del.textContent = '×'; del.title = 'Elimina';
  el.append(rs, del);
  o.el = el;
  layoutObject(o);
  p.overlay.append(el);
  if (state.selected === o) el.classList.add('selected');

  del.addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); deleteObject(o); });
  rs.addEventListener('pointerdown', (e) => startResize(e, o));
  el.addEventListener('pointerdown', (e) => startDrag(e, o));
}

function layoutObject(o) {
  const s = state.scale, el = o.el;
  el.style.left = o.x * s + 'px';
  el.style.top = o.y * s + 'px';
  if (o.type === 'image') {
    el.style.width = o.w * s + 'px';
    el.style.height = o.h * s + 'px';
  } else {
    el.style.fontSize = o.size * s + 'px';
    el.style.color = o.color;
    el.style.padding = TEXT_PAD * s + 'px';
    el.style.width = el.style.height = '';
  }
}

function measureText(o) {
  if (!o.el) return;
  const r = o.el.getBoundingClientRect();
  o.w = r.width / state.scale;
  o.h = r.height / state.scale;
}

function select(o) {
  if (state.selected && state.selected !== o) {
    state.selected.el?.classList.remove('selected');
    if (state.selected.type === 'text') stopEditing(state.selected);
  }
  state.selected = o;
  o?.el?.classList.add('selected');
  document.body.classList.toggle('sel-img', !!o && o.type === 'image');
  if (o && o.type === 'text') $('#textColor').value = o.color;
}

function deleteObject(o) {
  o.el?.remove();
  state.objects = state.objects.filter((x) => x !== o);
  if (state.selected === o) select(null);
}

function addObject(o) {
  o.id = nextId++;
  state.objects.push(o);
  drawObject(o);
  if (o.type === 'text') measureText(o);
  select(o);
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
}

/* Punto in cui inserire un nuovo oggetto: centro della parte visibile della pagina attiva. */
function insertionPoint(w, h) {
  const viewer = $('#viewer').getBoundingClientRect();
  let best = state.activePage, bestVis = -1;
  state.pages.forEach((p, i) => {
    const r = p.el.getBoundingClientRect();
    const vis = Math.max(0, Math.min(r.bottom, viewer.bottom) - Math.max(r.top, viewer.top));
    if (i === state.activePage && vis > 40) bestVis = Infinity, best = i;
    if (vis > bestVis) { bestVis = vis; best = i; }
  });
  const p = state.pages[best];
  const r = p.el.getBoundingClientRect();
  const s = state.scale;
  const cy = (Math.max(r.top, viewer.top) + Math.min(r.bottom, viewer.bottom)) / 2;
  let x = (r.width / s - w) / 2;
  let y = (cy - r.top) / s - h / 2;
  y = Math.max(0, Math.min(y, p.vp1.height - h));
  x = Math.max(0, Math.min(x, p.vp1.width - w));
  return { page: best, x, y };
}

async function insertImage(png) {
  if (!state.pdf) { toast('Prima apri un PDF.'); return; }
  const maxW = 180;
  const w = Math.min(maxW, png.w), h = (w * png.h) / png.w;
  const pos = insertionPoint(w, h);
  addObject({ type: 'image', ...pos, w, h, src: png.src });
  toast('Trascina la firma dove serve; il pallino blu la ridimensiona.');
}

function insertText(page, x, y, text = '') {
  const o = addObject({ type: 'text', page, x, y, w: 10, h: 10, text, size: 11, color: state.textColor });
  if (!text) startEditing(o);
  return o;
}

/* ---------------- trascinamento / ridimensionamento ---------------- */
/* Un dito (o il mouse) sposta l'oggetto; due dita lo ridimensionano (pinch).
 * Il secondo dito può anche cadere fuori dall'oggetto: viene agganciato al gesto in corso. */
let gesture = null; // { o, pointers: Map, mode, ... }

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
      o.x = Math.max(-o.w * 0.5, Math.min(g.ox + dx, p.vp1.width - o.w * 0.5));
      o.y = Math.max(-o.h * 0.5, Math.min(g.oy + dy, p.vp1.height - o.h * 0.5));
      layoutObject(o);
    } else {
      const [a, b] = [...g.pointers.values()];
      const k = Math.max(0.1, Math.min(10, dist(a, b) / g.d0));
      if (o.type === 'image') {
        o.w = Math.max(10, g.w0 * k); o.h = o.w * g.h0 / g.w0;
        o.x = g.cx - o.w / 2; o.y = g.cy - o.h / 2;
        layoutObject(o);
      } else {
        o.size = Math.max(4, Math.min(120, g.size0 * k));
        layoutObject(o); measureText(o);
        o.x = g.cx - o.w / 2; o.y = g.cy - o.h / 2;
        layoutObject(o);
      }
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
    if (!g.moved && o.type === 'text' && g.wasSelected) startEditing(o);
  };
  o.el.addEventListener('pointermove', move);
  o.el.addEventListener('pointerup', up);
  o.el.addEventListener('pointercancel', up);
}

function startResize(e, o) {
  e.preventDefault();
  e.stopPropagation();
  if (o.type === 'text') stopEditing(o);
  select(o);
  const s = state.scale;
  const sx = e.clientX, w0 = o.w, h0 = o.h, size0 = o.size;
  const t = e.currentTarget;
  t.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const k = Math.max(0.1, (w0 + (ev.clientX - sx) / s) / w0);
    if (o.type === 'image') { o.w = w0 * k; o.h = h0 * k; }
    else { o.size = Math.max(4, Math.min(120, size0 * k)); }
    layoutObject(o);
    if (o.type === 'text') measureText(o);
  };
  const up = () => {
    t.removeEventListener('pointermove', move);
    t.removeEventListener('pointerup', up);
    t.removeEventListener('pointercancel', up);
  };
  t.addEventListener('pointermove', move);
  t.addEventListener('pointerup', up);
  t.addEventListener('pointercancel', up);
}

/* ---------------- esportazione ---------------- */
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
    const info = state.pages[o.page];
    const vp1 = info.vp1;
    const rot = degrees(((vp1.rotation % 360) + 360) % 360);
    if (o.type === 'image') {
      let img = imgCache.get(o.src);
      if (!img) { img = await doc.embedPng(o.src); imgCache.set(o.src, img); }
      const [x, y] = vp1.convertToPdfPoint(o.x, o.y + o.h);
      pg.drawImage(img, { x, y, width: o.w, height: o.h, rotate: rot });
    } else {
      const lines = o.text.split('\n');
      lines.forEach((line, i) => {
        if (!line) return;
        const by = o.y + TEXT_PAD + o.size * (BASELINE + i * LINE_H);
        const [x, y] = vp1.convertToPdfPoint(o.x + TEXT_PAD, by);
        pg.drawText(safeText(font, line), { x, y, size: o.size, font, color: hexToRgb(o.color), rotate: rot });
      });
    }
  }

  // 3) salvataggio (con ripiego se l'aggiornamento grafico dei campi fallisce)
  let flattened = false;
  if (form && flatten) {
    try { form.flatten(); flattened = true; }
    catch (e) { console.warn(e); toast('Non sono riuscito ad appiattire i campi: li lascio modificabili.'); }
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
  let out;
  try {
    out = await doc.save();
  } catch (e) {
    console.warn('save con updateFieldAppearances fallito, riprovo', e);
    try { form?.acroForm.dict.set(PDFLib.PDFName.of('NeedAppearances'), PDFLib.PDFBool.True); } catch {}
    out = await doc.save({ updateFieldAppearances: false });
  }
  return out;
}

async function download() {
  if (!state.pdf) return;
  if (state.selected?.type === 'text') stopEditing(state.selected);
  const btn = $('#downloadBtn');
  btn.disabled = true;
  try {
    const out = await buildPdf();
    const blob = new Blob([out], { type: 'application/pdf' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = state.fileName.replace(/\.pdf$/i, '') + '_compilato.pdf';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    toast('PDF scaricato.');
  } catch (e) {
    console.error(e);
    toast('Errore durante la creazione del PDF: ' + (e.message || e), 5000);
  } finally {
    btn.disabled = false;
  }
}

/* ---------------- firma salvata ---------------- */
function refreshSigButton() {
  const has = !!localStorage.getItem(SIG_KEY);
  $('#insertSig').disabled = !has;
  $('#insertSig').title = has ? 'Inserisci la firma salvata in questo browser'
    : 'Nessuna firma salvata: incolla o disegna una firma, poi "★ Salva come mia firma"';
}

/* ---------------- firma disegnata ---------------- */
function setupSigPad() {
  const dlg = $('#sigDialog'), pad = $('#sigPad'), ctx = pad.getContext('2d');
  let drawing = false, last = null, empty = true;
  const pos = (e) => {
    const r = pad.getBoundingClientRect();
    return [(e.clientX - r.left) * pad.width / r.width, (e.clientY - r.top) * pad.height / r.height];
  };
  const clear = () => { ctx.clearRect(0, 0, pad.width, pad.height); empty = true; };
  pad.addEventListener('pointerdown', (e) => {
    drawing = true; last = pos(e); pad.setPointerCapture(e.pointerId);
    ctx.beginPath(); ctx.arc(last[0], last[1], 1.3, 0, 7); ctx.fillStyle = '#0b1f5c'; ctx.fill();
    empty = false;
  });
  pad.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const p = pos(e);
    ctx.strokeStyle = '#0b1f5c'; ctx.lineWidth = 2.6; ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(...p); ctx.stroke();
    last = p;
  });
  const end = () => (drawing = false);
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
  $('#drawSig').onclick = () => { clear(); dlg.showModal(); };
  onTap($('#sigClear'), clear);
  onTap($('#sigCancel'), () => dlg.close());
  onTap($('#sigUse'), async () => {
    if (empty) { dlg.close(); return; }
    const png = trimCanvas(pad);
    dlg.close();
    await insertImage(png);
    toast('Firma inserita. Usa "★ Salva come mia firma" per ritrovarla la prossima volta.', 4000);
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

/* ---------------- eventi ---------------- */
function bind() {
  const onFile = (e) => { const f = e.target.files[0]; if (f) openPdf(f); e.target.value = ''; };
  $('#fileInput').addEventListener('change', onFile);
  $('#fileInput2').addEventListener('change', onFile);

  $('#imgInput').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (f) insertImage(await toPng(f));
  });

  // Ctrl+V: immagini (firma) o testo
  document.addEventListener('paste', async (e) => {
    const items = [...(e.clipboardData?.items || [])];
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    if (imgItem) {
      e.preventDefault();
      const blob = imgItem.getAsFile();
      if (blob) insertImage(await toPng(blob));
      return;
    }
    if (isEditable(document.activeElement)) return; // incolla normale dentro campi/testi
    const text = e.clipboardData?.getData('text/plain');
    if (text && state.pdf) {
      e.preventDefault();
      const pos = insertionPoint(100, 14);
      const o = insertText(pos.page, pos.x, pos.y, text.replace(/\r\n?/g, '\n'));
      stopEditing(o);
    }
  });

  // clic su pagina: deseleziona o crea testo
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
    if (state.textMode && pageEl) {
      e.preventDefault();
      const r = pageEl.getBoundingClientRect(), s = state.scale;
      const size = 11;
      insertText(+pageEl.dataset.index, (e.clientX - r.left) / s - TEXT_PAD,
        (e.clientY - r.top) / s - TEXT_PAD - size * 0.6);
      setTextMode(false);
      return;
    }
    select(null);
  });

  const setTextMode = (on) => {
    state.textMode = on;
    $('#textTool').classList.toggle('active', on);
    document.body.classList.toggle('text-mode', on);
    if (on) toast('Clicca sulla pagina dove vuoi scrivere.');
  };
  $('#textTool').onclick = () => setTextMode(!state.textMode);

  $('#textColor').addEventListener('input', (e) => {
    state.textColor = e.target.value;
    const o = state.selected;
    if (o?.type === 'text') { o.color = e.target.value; layoutObject(o); }
  });
  const fontStep = (d) => {
    const o = state.selected;
    if (o?.type !== 'text') { toast('Seleziona prima un testo.'); return; }
    o.size = Math.max(4, Math.min(120, o.size + d));
    layoutObject(o); measureText(o);
  };
  $('#fontDown').onclick = () => fontStep(-1);
  $('#fontUp').onclick = () => fontStep(1);

  $('#saveSig').onclick = () => {
    const o = state.selected;
    if (o?.type !== 'image') return;
    try {
      localStorage.setItem(SIG_KEY, JSON.stringify({ src: o.src, w: o.w, h: o.h }));
      refreshSigButton();
      toast('Firma salvata in questo browser. La ritrovi con "✍︎ La mia firma".');
    } catch { toast('Immagine troppo grande per essere salvata nel browser.'); }
  };
  $('#insertSig').onclick = () => {
    const raw = localStorage.getItem(SIG_KEY);
    if (!raw) return;
    const sig = JSON.parse(raw);
    const pos = insertionPoint(sig.w, sig.h);
    addObject({ type: 'image', ...pos, w: sig.w, h: sig.h, src: sig.src });
  };
  $('#removeBg').onclick = async () => {
    const o = state.selected;
    if (o?.type !== 'image') return;
    const png = await removeWhite(o.src);
    const k = o.w / (o.el.querySelector('img').naturalWidth || png.w);
    o.src = png.src; o.w = png.w * k; o.h = png.h * k;
    drawObject(o);
    toast('Sfondo reso trasparente.');
  };

  const zoom = (f) => {
    const v = $('#viewer');
    const rel = v.scrollTop / Math.max(1, v.scrollHeight);
    state.scale = Math.max(0.3, Math.min(4, state.scale * f));
    renderAll().then(() => {});
    v.scrollTop = rel * v.scrollHeight;
  };
  $('#zoomIn').onclick = () => zoom(1.2);
  $('#zoomOut').onclick = () => zoom(1 / 1.2);
  $('#downloadBtn').onclick = download;

  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && state.selected && !isEditable(document.activeElement)) {
      e.preventDefault(); deleteObject(state.selected);
    } else if (e.key === 'Escape') {
      if (state.selected?.type === 'text') stopEditing(state.selected);
      select(null); setTextMode(false);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && state.pdf) {
      e.preventDefault(); download();
    }
  });

  // trascina e rilascia: PDF da aprire o immagini da inserire
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; document.body.classList.add('dragover'); });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragover'); } });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragover');
    const f = e.dataTransfer?.files?.[0];
    if (!f) return;
    if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) openPdf(f);
    else if (f.type.startsWith('image/')) {
      const pageEl = e.target.closest?.('.page');
      if (pageEl) state.activePage = +pageEl.dataset.index;
      insertImage(await toPng(f));
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (state.objects.length || [...state.fields.values()].some((f) => f.dirty)) { e.preventDefault(); e.returnValue = ''; }
  });
}

bind();
setupSigPad();
refreshSigButton();
