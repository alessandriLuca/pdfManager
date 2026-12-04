/* PDF Manager – strumenti: Unisci e organizza, Comprimi.
 * Usa gli helper globali di app.js ($, $$, toast, clamp, icon, loadImage, openPdf). */
'use strict';

/* =================== utilità =================== */
const fmtSize = (n) => {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return Math.round(n / 1024) + ' KB';
  return (n / 1048576).toFixed(n < 10485760 ? 2 : 1).replace('.', ',') + ' MB';
};
const baseName = (n) => n.replace(/\.[^.]+$/, '');
const isPdfFile = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isImageFile = (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(f.name);

function downloadBlob(data, name, type = 'application/pdf') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 15000);
}

const canvasToBytes = (c, type, q) => new Promise((res, rej) =>
  c.toBlob((b) => (b ? b.arrayBuffer().then((ab) => res(new Uint8Array(ab))) : rej(new Error('toBlob'))), type, q));

const nextFrame = () => new Promise((r) => setTimeout(r, 0));

/* ---------- ZIP (solo archiviazione: i PDF sono già compressi) ---------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function makeZip(files) {
  const enc = new TextEncoder();
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const parts = [], central = [];
  let offset = 0;
  const used = new Set();
  for (const f of files) {
    let name = f.name, i = 2;
    while (used.has(name)) name = baseName(f.name) + ` (${i++})` + (f.name.match(/\.[^.]+$/)?.[0] || '');
    used.add(name);
    const nb = enc.encode(name), crc = crc32(f.data), size = f.data.length;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true); lh.setUint16(10, time, true); lh.setUint16(12, date, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, size, true); lh.setUint32(22, size, true);
    lh.setUint16(26, nb.length, true); lh.setUint16(28, 0, true);
    parts.push(lh, nb, f.data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true); ch.setUint16(12, time, true);
    ch.setUint16(14, date, true); ch.setUint32(16, crc, true); ch.setUint32(20, size, true);
    ch.setUint32(24, size, true); ch.setUint16(28, nb.length, true);
    ch.setUint32(42, offset, true);
    central.push(ch, nb);
    offset += 30 + nb.length + size;
  }
  const cdSize = central.reduce((n, p) => n + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

/* ---------- pagina PDF -> immagine JPEG (per scansioni e PDF protetti) ---------- */
async function renderPageJpeg(page, dpi, quality) {
  const vp1 = page.getViewport({ scale: 1 });
  let scale = dpi / 72;
  const maxPx = 14e6;
  if (vp1.width * vp1.height * scale * scale > maxPx) scale = Math.sqrt(maxPx / (vp1.width * vp1.height));
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
  const bytes = await canvasToBytes(c, 'image/jpeg', quality);
  c.width = c.height = 0;
  return { bytes, w: vp1.width, h: vp1.height };
}

/* =================== sezioni (routing) =================== */
const MODE_BY_HASH = { '': 'edit', '#': 'edit', '#firma': 'edit', '#unisci': 'merge', '#comprimi': 'compress', '#converti': 'convert' };

function setMode(mode) {
  const prev = document.body.dataset.mode;
  document.body.dataset.mode = mode;
  $$('.modes .mode').forEach((a) => a.classList.toggle('on', a.dataset.mode === mode));
  closePopovers();
  if (mode !== 'edit') {
    finishEditing();
    select(null);
    setPlacing(null);
  } else if (prev !== 'edit' && state.pdf) {
    requestAnimationFrame(() => { updateCurrentPage(); positionObjbar(); });
  }
  const titles = { edit: state.pdf ? state.fileName + ' – PDF Manager' : 'PDF Manager – compila e firma', merge: 'Unisci PDF – PDF Manager', compress: 'Comprimi PDF – PDF Manager', convert: 'Converti – PDF Manager' };
  document.title = titles[mode];
}

function routeFromHash() {
  setMode(MODE_BY_HASH[location.hash] || 'edit');
}

/* Riceve i file trascinati o scelti fuori dalla sezione giusta. */
function toolsDrop(files) {
  const mode = document.body.dataset.mode;
  if (mode === 'convert') {
    const imgs = files.filter((f) => !isPdfFile(f) && isImageFile(f)), pdfs = files.filter(isPdfFile);
    if (pdfs.length) { setConvDir('pdf2img'); addConvertFiles(pdfs); }
    if (imgs.length) addMergeFiles(imgs);
    return;
  }
  if (mode === 'compress') {
    const pdfs = files.filter(isPdfFile);
    if (pdfs.length < files.length) toast('Comprimi accetta solo PDF', { type: 'info' });
    addCompressFiles(pdfs);
  } else {
    addMergeFiles(files);
  }
}

/* =================== UNISCI E ORGANIZZA =================== */
const COLORS = ['#5b5bf6', '#e5484d', '#12a594', '#f76b15', '#a855f7', '#0091ff', '#e93d82', '#46a758', '#d4a72c'];
const merge = { sources: new Map(), pages: [], sel: new Set(), lastSel: null, nextSrc: 1, nextPage: 1, colorIdx: 0 };
let mergeIO = null;

async function imageToStored(file) {
  // passa da canvas: applica l'orientamento EXIF delle foto e normalizza il formato
  const bmp = await createImageBitmap(file).catch(async () => {
    const url = URL.createObjectURL(file);
    try { return await loadImage(url); } finally { URL.revokeObjectURL(url); }
  });
  const w0 = bmp.width || bmp.naturalWidth, h0 = bmp.height || bmp.naturalHeight;
  const k = Math.min(1, 3000 / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
  const ctx = c.getContext('2d');
  const png = /png|gif|webp/i.test(file.type);
  if (!png) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  const fmt = png ? 'png' : 'jpg';
  const bytes = await canvasToBytes(c, png ? 'image/png' : 'image/jpeg', 0.9);
  return { fmt, bytes, w: c.width, h: c.height, canvas: c };
}

async function addMergeFiles(files) {
  files = [...files];
  if (!files.length) return;
  if (location.hash !== '#unisci') location.hash = '#unisci';
  let added = 0, skipped = 0;
  for (const f of files) {
    try {
      if (isPdfFile(f)) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
        const src = { id: merge.nextSrc++, name: f.name, kind: 'pdf', bytes, pdf, numPages: pdf.numPages, color: COLORS[merge.colorIdx++ % COLORS.length] };
        merge.sources.set(src.id, src);
        for (let i = 0; i < pdf.numPages; i++) merge.pages.push({ id: merge.nextPage++, src: src.id, index: i, rot: 0 });
        added++;
      } else if (isImageFile(f)) {
        const img = await imageToStored(f);
        const src = { id: merge.nextSrc++, name: f.name, kind: 'image', ...img, numPages: 1, color: COLORS[merge.colorIdx++ % COLORS.length] };
        merge.sources.set(src.id, src);
        merge.pages.push({ id: merge.nextPage++, src: src.id, index: 0, rot: 0 });
        added++;
      } else skipped++;
    } catch (e) {
      console.warn(e);
      skipped++;
      toast(e?.name === 'PasswordException' ? `${f.name}: protetto da password` : `Non riesco a leggere ${f.name}`, { type: 'err' });
    }
  }
  renderMerge();
  if (added) toast(`${added} file aggiunt${added === 1 ? 'o' : 'i'} · ${merge.pages.length} pagine in totale`);
  else if (skipped && !added) toast('Nessun file valido: usa PDF o immagini', { type: 'err' });
}

function renderMerge() {
  const view = $('#mergeView');
  const has = merge.pages.length > 0;
  view.classList.toggle('has-items', has);
  $('#mergeActions').hidden = !has;
  $('#imgOptsBtn').hidden = ![...merge.sources.values()].some((x) => x.kind === 'image');
  $('#mergeHint').hidden = !has;
  // chip dei file
  const chips = $('#mergeFiles');
  chips.innerHTML = '';
  for (const src of merge.sources.values()) {
    const n = merge.pages.filter((p) => p.src === src.id).length;
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.style.setProperty('--c', src.color);
    chip.innerHTML = `<span class="dot"></span><span class="name"></span><span class="muted">${n} pag.</span><button class="x" title="Togli questo file">${icon('x')}</button>`;
    chip.querySelector('.name').textContent = src.name;
    chip.querySelector('.x').addEventListener('click', () => removeSource(src.id));
    chips.append(chip);
  }
  // griglia
  mergeIO?.disconnect();
  mergeIO = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { mergeIO.unobserve(e.target); drawThumb(e.target); }
  }, { root: view, rootMargin: '500px 0px' });
  const grid = $('#mergeGrid');
  grid.innerHTML = '';
  merge.pages.forEach((p, i) => grid.append(makeCard(p, i)));
  updateSelUI();
}

function makeCard(p, i) {
  const src = merge.sources.get(p.src);
  const card = document.createElement('div');
  card.className = 'pcard' + (merge.sel.has(p.id) ? ' sel' : '');
  card.dataset.id = p.id;
  card.style.setProperty('--c', src.color);
  card.innerHTML = `
    <span class="pnum">${i + 1}</span>
    <span class="pcheck">${icon('check')}</span>
    <div class="pthumb"><canvas class="blank"></canvas></div>
    <div class="pactions">
      <button data-act="rotate" title="Ruota di 90°">${icon('rotate')}</button>
      <button data-act="dup" title="Duplica">${icon('copy')}</button>
      <button data-act="del" class="danger" title="Elimina">${icon('trash')}</button>
      <button class="pgrip" title="Trascina per spostare">${icon('grip')}</button>
    </div>
    <div class="pmeta"><span class="dot"></span><span class="fname"></span>${src.kind === 'pdf' ? `<b>p.${p.index + 1}</b>` : ''}</div>`;
  card.querySelector('.fname').textContent = src.name;
  card.querySelector('.pactions').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !b.dataset.act) return;
    e.stopPropagation();
    if (b.dataset.act === 'rotate') rotatePages([p.id]);
    else if (b.dataset.act === 'del') deletePages([p.id]);
    else duplicatePage(p.id);
  });
  card.addEventListener('pointerdown', (e) => startCardDrag(e, card));
  card.addEventListener('click', (e) => {
    if (card._dragged) { card._dragged = false; return; }
    if (e.target.closest('.pactions, .pgrip')) return;
    toggleSel(p.id, e.shiftKey);
  });
  mergeIO.observe(card);
  return card;
}

async function drawThumb(card) {
  const p = merge.pages.find((x) => x.id === +card.dataset.id);
  if (!p) return;
  const src = merge.sources.get(p.src);
  const canvas = card.querySelector('canvas');
  const box = 150 * 2; // lato massimo in pixel (retina)
  try {
    if (src.kind === 'pdf') {
      const page = await src.pdf.getPage(p.index + 1);
      const rotation = (page.rotate + p.rot) % 360;
      const v1 = page.getViewport({ scale: 1, rotation });
      const vp = page.getViewport({ scale: box / Math.max(v1.width, v1.height), rotation });
      const c = document.createElement('canvas');
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      canvas.replaceWith(c);
    } else {
      const s = src.canvas;
      const r = p.rot % 360, swap = r % 180 !== 0;
      const k = box / Math.max(s.width, s.height);
      const w = Math.round(s.width * k), h = Math.round(s.height * k);
      const c = document.createElement('canvas');
      c.width = swap ? h : w; c.height = swap ? w : h;
      const ctx = c.getContext('2d');
      ctx.translate(c.width / 2, c.height / 2);
      ctx.rotate(r * Math.PI / 180);
      ctx.drawImage(s, -w / 2, -h / 2, w, h);
      canvas.replaceWith(c);
    }
  } catch (e) { console.warn(e); }
}

function renumber() {
  $$('#mergeGrid .pcard').forEach((c, i) => (c.querySelector('.pnum').textContent = i + 1));
}

function syncOrderFromDom() {
  const byId = new Map(merge.pages.map((p) => [p.id, p]));
  merge.pages = $$('#mergeGrid .pcard').map((c) => byId.get(+c.dataset.id));
  renumber();
}

function removeSource(id) {
  merge.sources.delete(id);
  merge.pages = merge.pages.filter((p) => p.src !== id);
  for (const s of [...merge.sel]) if (!merge.pages.some((p) => p.id === s)) merge.sel.delete(s);
  renderMerge();
}

function deletePages(ids) {
  const set = new Set(ids);
  merge.pages = merge.pages.filter((p) => !set.has(p.id));
  ids.forEach((id) => merge.sel.delete(id));
  // togli i file rimasti senza pagine
  for (const src of [...merge.sources.values()]) if (!merge.pages.some((p) => p.src === src.id)) merge.sources.delete(src.id);
  renderMerge();
}

function rotatePages(ids) {
  for (const id of ids) {
    const p = merge.pages.find((x) => x.id === id);
    if (!p) continue;
    p.rot = (p.rot + 90) % 360;
    const card = $(`#mergeGrid .pcard[data-id="${id}"]`);
    if (card) drawThumb(card);
  }
}

function duplicatePage(id) {
  const i = merge.pages.findIndex((x) => x.id === id);
  if (i < 0) return;
  merge.pages.splice(i + 1, 0, { ...merge.pages[i], id: merge.nextPage++ });
  renderMerge();
}

function toggleSel(id, range) {
  if (range && merge.lastSel != null) {
    const ids = merge.pages.map((p) => p.id);
    const a = ids.indexOf(merge.lastSel), b = ids.indexOf(id);
    if (a >= 0 && b >= 0) ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((x) => merge.sel.add(x));
  } else if (merge.sel.has(id)) merge.sel.delete(id);
  else merge.sel.add(id);
  merge.lastSel = id;
  updateSelUI();
}

function updateSelUI() {
  $$('#mergeGrid .pcard').forEach((c) => c.classList.toggle('sel', merge.sel.has(+c.dataset.id)));
  const n = merge.sel.size;
  $('#mergeSelBar').hidden = n === 0;
  $('#mergeGrid').classList.toggle('selecting', n > 0);
  $('#mergeSelCount').textContent = n === 1 ? '1 pagina selezionata' : `${n} pagine selezionate`;
}

const selectedInOrder = () => merge.pages.filter((p) => merge.sel.has(p.id));

/* ---------- trascinamento delle pagine (mouse ovunque, touch dalla maniglia) ---------- */
function flip(container, mutate) {
  const cards = [...container.children];
  const before = new Map(cards.map((c) => [c, c.getBoundingClientRect()]));
  mutate();
  for (const c of cards) {
    if (c.classList.contains('placeholder')) continue;
    const a = before.get(c), b = c.getBoundingClientRect();
    const dx = a.left - b.left, dy = a.top - b.top;
    if (!dx && !dy) continue;
    c.style.transition = 'none';
    c.style.transform = `translate(${dx}px, ${dy}px)`;
    requestAnimationFrame(() => {
      c.style.transition = 'transform .18s ease';
      c.style.transform = '';
    });
  }
}

function startCardDrag(e, card) {
  const viaGrip = !!e.target.closest('.pgrip');
  if (!viaGrip && e.target.closest('.pactions')) return;
  if (e.pointerType !== 'mouse' && !viaGrip) return; // su touch si scorre, si trascina dalla maniglia
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (viaGrip) e.preventDefault();
  const grid = $('#mergeGrid'), view = $('#mergeView');
  const sx = e.clientX, sy = e.clientY;
  let ghost = null, offX = 0, offY = 0, lastX = sx, lastY = sy, scrollRaf = 0;
  const pid = e.pointerId;
  // ascoltiamo sulla finestra: spostando la scheda nel DOM il browser perde la "cattura" del puntatore

  const begin = () => {
    const r = card.getBoundingClientRect();
    offX = sx - r.left; offY = sy - r.top;
    ghost = card.cloneNode(true);
    ghost.classList.add('ghost');
    ghost.classList.remove('sel');
    ghost.style.width = r.width + 'px';
    // la miniatura nel clone è un canvas vuoto: copiamo il disegno
    const src = card.querySelector('.pthumb canvas'), dst = ghost.querySelector('.pthumb canvas');
    if (src && dst && src.width) { dst.width = src.width; dst.height = src.height; dst.className = ''; dst.getContext('2d').drawImage(src, 0, 0); }
    document.body.append(ghost);
    card.classList.add('placeholder');
    card._dragged = true;
  };
  const autoScroll = () => {
    const vr = view.getBoundingClientRect();
    const edge = 70;
    let dy = 0;
    if (lastY < vr.top + edge) dy = -Math.ceil((vr.top + edge - lastY) / 6);
    else if (lastY > vr.bottom - edge) dy = Math.ceil((lastY - (vr.bottom - edge)) / 6);
    if (dy) { view.scrollTop += dy; reorderAt(lastX, lastY); }
    scrollRaf = requestAnimationFrame(autoScroll);
  };
  const reorderAt = (x, y) => {
    const el = document.elementFromPoint(x, y)?.closest('.pcard');
    if (!el || el === card || el.classList.contains('ghost') || el.parentNode !== grid) return;
    const r = el.getBoundingClientRect();
    const after = x > r.left + r.width / 2;
    const ref = after ? el.nextSibling : el;
    if (ref === card || card.nextSibling === ref) return;
    flip(grid, () => grid.insertBefore(card, ref));
  };
  const move = (ev) => {
    if (ev.pointerId !== pid) return;
    if (ghost) ev.preventDefault();
    lastX = ev.clientX; lastY = ev.clientY;
    if (!ghost) {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      begin();
      scrollRaf = requestAnimationFrame(autoScroll);
    }
    ghost.style.left = ev.clientX - offX + 'px';
    ghost.style.top = ev.clientY - offY + 'px';
    reorderAt(ev.clientX, ev.clientY);
  };
  const up = (ev) => {
    if (ev.pointerId !== pid) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    cancelAnimationFrame(scrollRaf);
    if (!ghost) return;
    ghost.remove();
    card.classList.remove('placeholder');
    syncOrderFromDom();
  };
  window.addEventListener('pointermove', move, { passive: false });
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

/* ---------- esportazione ---------- */
async function buildMerged(pages) {
  const { PDFDocument, degrees } = PDFLib;
  const out = await PDFDocument.create();
  const libDocs = new Map(), imgs = new Map();
  for (const p of pages) {
    const src = merge.sources.get(p.src);
    if (src.kind === 'pdf') {
      let d = libDocs.get(src.id);
      if (d === undefined) {
        try {
          d = await PDFDocument.load(src.bytes, { ignoreEncryption: true });
          if (d.isEncrypted) d = null; // pdf-lib non decifra: useremo l'immagine della pagina
        } catch (e) { console.warn(e); d = null; }
        libDocs.set(src.id, d);
      }
      if (d) {
        const [pg] = await out.copyPages(d, [p.index]);
        out.addPage(pg);
        if (p.rot) pg.setRotation(degrees((pg.getRotation().angle + p.rot) % 360));
      } else {
        const page = await src.pdf.getPage(p.index + 1);
        const r = await renderPageJpeg(page, 150, 0.85);
        const img = await out.embedJpg(r.bytes);
        const pg = out.addPage([r.w, r.h]);
        pg.drawImage(img, { x: 0, y: 0, width: r.w, height: r.h });
        if (p.rot) pg.setRotation(degrees(p.rot));
      }
    } else {
      let img = imgs.get(src.id);
      if (!img) { img = src.fmt === 'png' ? await out.embedPng(src.bytes) : await out.embedJpg(src.bytes); imgs.set(src.id, img); }
      // pagina secondo le opzioni (formato, margine, orientamento), foto adattata senza deformarla
      const m = +opts.margin || 0;
      let W, H;
      if (opts.size === 'fit') {
        const k0 = (841.89 - 2 * m) / Math.max(src.w, src.h);
        W = src.w * k0 + 2 * m; H = src.h * k0 + 2 * m;
      } else {
        const [a, b] = opts.size === 'letter' ? [612, 792] : [595.28, 841.89];
        const land = opts.orient === 'landscape' || (opts.orient === 'auto' && src.w > src.h);
        [W, H] = land ? [b, a] : [a, b];
      }
      const k = Math.min((W - 2 * m) / src.w, (H - 2 * m) / src.h);
      const w = src.w * k, h = src.h * k;
      const pg = out.addPage([W, H]);
      pg.drawImage(img, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
      if (p.rot) pg.setRotation(degrees(p.rot));
    }
  }
  out.setProducer('PDF Manager');
  out.setCreator('PDF Manager');
  return out.save();
}

function mergedName(suffix = '_unito') {
  const first = merge.sources.values().next().value;
  if (!first) return 'documento.pdf';
  return (merge.sources.size === 1 ? baseName(first.name) + (suffix === '_unito' ? '_modificato' : suffix) : baseName(first.name) + suffix) + '.pdf';
}

async function withBusy(btn, fn) {
  const old = btn.disabled;
  btn.disabled = true;
  try { await fn(); } catch (e) { console.error(e); toast('Qualcosa è andato storto: ' + (e.message || e), { type: 'err', ms: 5000 }); }
  finally { btn.disabled = old; }
}

/* =================== COMPRIMI =================== */
const comp = { level: 'medium', items: [], running: false, nextId: 1 };

/* Leggera: riorganizza il file (object stream) e toglie i metadati XMP. */
function stripMetadata(doc) {
  const { PDFName } = PDFLib;
  try { doc.catalog.delete(PDFName.of('Metadata')); } catch {}
  doc.setProducer('PDF Manager');
}

async function inflate(bytes) {
  const ds = new DecompressionStream('deflate');
  const res = new Response(new Blob([bytes]).stream().pipeThrough(ds));
  return new Uint8Array(await res.arrayBuffer());
}

/* Annulla il predittore PNG (Predictor >= 10) di uno stream Flate. */
function unpredictPng(data, w, comps) {
  const rowLen = w * comps, stride = rowLen + 1;
  const rows = Math.floor(data.length / stride);
  const out = new Uint8Array(rows * rowLen);
  for (let y = 0; y < rows; y++) {
    const ft = data[y * stride], src = y * stride + 1, dst = y * rowLen, prev = dst - rowLen;
    for (let x = 0; x < rowLen; x++) {
      const raw = data[src + x];
      const a = x >= comps ? out[dst + x - comps] : 0;
      const b = y > 0 ? out[prev + x] : 0;
      const c = x >= comps && y > 0 ? out[prev + x - comps] : 0;
      let v;
      switch (ft) {
        case 1: v = raw + a; break;
        case 2: v = raw + b; break;
        case 3: v = raw + ((a + b) >> 1); break;
        case 4: { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = raw + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); break; }
        default: v = raw;
      }
      out[dst + x] = v & 255;
    }
  }
  return out;
}

/* Consigliata: ricomprime le immagini in JPEG più leggeri, il testo resta vettoriale. */
async function recompressImages(doc, { maxDim, quality }, onProgress) {
  const { PDFName, PDFRawStream, PDFArray, PDFNumber, PDFDict, PDFRef } = PDFLib;
  const N = (s) => PDFName.of(s);
  const ctx = doc.context;
  const all = ctx.enumerateIndirectObjects();

  // le maschere di trasparenza devono restare in scala di grigi: non le tocchiamo
  const masks = new Set();
  for (const [, obj] of all) {
    const dict = obj instanceof PDFRawStream ? obj.dict : obj instanceof PDFDict ? obj : null;
    const sm = dict?.get(N('SMask'));
    if (sm instanceof PDFRef) masks.add(sm.tag);
    const mk = dict?.get(N('Mask'));
    if (mk instanceof PDFRef) masks.add(mk.tag);
  }

  const candidates = all.filter(([ref, obj]) =>
    obj instanceof PDFRawStream && obj.dict.get(N('Subtype')) === N('Image') && !masks.has(ref.tag));
  let done = 0, changed = 0, saved = 0;
  const num = (d, k) => { const v = d.lookup(N(k)); return v instanceof PDFNumber ? v.asNumber() : undefined; };

  for (const [ref, obj] of candidates) {
    onProgress?.(done++ / Math.max(1, candidates.length));
    await nextFrame();
    try {
      const d = obj.dict;
      if (d.lookup(N('ImageMask'))?.toString() === 'true' || d.get(N('Decode'))) continue;
      if (d.lookup(N('Mask')) instanceof PDFArray) continue;
      const w = num(d, 'Width'), h = num(d, 'Height');
      if (!w || !h || w * h < 120 * 120 || w * h > 50e6) continue;

      let filter = d.lookup(N('Filter'));
      if (filter instanceof PDFArray) filter = filter.size() === 1 ? filter.lookup(0) : null;
      if (filter !== N('DCTDecode') && filter !== N('FlateDecode')) continue;

      // spazio colore: solo grigio o RGB (niente CMYK, Indexed, Separation)
      let cs = d.lookup(N('ColorSpace')), comps = 0;
      if (cs === N('DeviceRGB')) comps = 3;
      else if (cs === N('DeviceGray')) comps = 1;
      else if (cs instanceof PDFArray) {
        const kind = cs.lookup(0);
        if (kind === N('ICCBased')) { const icc = cs.lookup(1); const n = icc?.dict?.lookup(N('N')); comps = n instanceof PDFNumber ? n.asNumber() : 0; }
        else if (kind === N('CalRGB')) comps = 3;
        else if (kind === N('CalGray')) comps = 1;
      }
      if (comps !== 1 && comps !== 3) continue;

      let source; // ImageBitmap o canvas a piena risoluzione
      if (filter === N('DCTDecode')) {
        source = await createImageBitmap(new Blob([obj.contents], { type: 'image/jpeg' }));
      } else {
        if (num(d, 'BitsPerComponent') !== 8) continue;
        let parms = d.lookup(N('DecodeParms'));
        if (parms instanceof PDFArray) parms = parms.lookup(0);
        const pred = parms instanceof PDFDict ? num(parms, 'Predictor') || 1 : 1;
        if (pred > 1 && pred < 10) continue; // predittore TIFF: raro, lo saltiamo
        let raw = await inflate(obj.contents);
        if (pred >= 10) raw = unpredictPng(raw, w, comps);
        if (raw.length < w * h * comps) continue;
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const id = c.getContext('2d').createImageData(w, h);
        const px = id.data;
        for (let i = 0, j = 0; i < w * h; i++, j += comps) {
          const o = i * 4;
          if (comps === 3) { px[o] = raw[j]; px[o + 1] = raw[j + 1]; px[o + 2] = raw[j + 2]; }
          else px[o] = px[o + 1] = px[o + 2] = raw[j];
          px[o + 3] = 255;
        }
        c.getContext('2d').putImageData(id, 0, 0);
        source = c;
      }

      const k = Math.min(1, maxDim / Math.max(w, h));
      const nw = Math.max(1, Math.round(w * k)), nh = Math.max(1, Math.round(h * k));
      const c2 = document.createElement('canvas');
      c2.width = nw; c2.height = nh;
      const g = c2.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(source, 0, 0, nw, nh);
      source.close?.();
      const jpg = await canvasToBytes(c2, 'image/jpeg', quality);
      c2.width = c2.height = 0;
      if (jpg.length >= obj.contents.length * 0.92) continue; // non ne vale la pena

      const nd = { Type: 'XObject', Subtype: 'Image', Width: nw, Height: nh, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'DCTDecode' };
      for (const key of ['SMask', 'Intent', 'Interpolate', 'OC', 'Mask']) { const v = d.get(N(key)); if (v) nd[key] = v; }
      ctx.assign(ref, ctx.stream(jpg, nd));
      saved += obj.contents.length - jpg.length;
      changed++;
    } catch (e) { console.warn('immagine saltata', e); }
  }
  onProgress?.(1);
  return { changed, total: candidates.length, saved };
}

/* Forte: ogni pagina diventa un'immagine JPEG (ideale per le scansioni). */
async function rasterizeAll(bytes, { dpi, quality }, onProgress) {
  const { PDFDocument } = PDFLib;
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  const out = await PDFDocument.create();
  for (let i = 1; i <= pdf.numPages; i++) {
    onProgress?.((i - 1) / pdf.numPages);
    const page = await pdf.getPage(i);
    const r = await renderPageJpeg(page, dpi, quality);
    const img = await out.embedJpg(r.bytes);
    const pg = out.addPage([r.w, r.h]);
    pg.drawImage(img, { x: 0, y: 0, width: r.w, height: r.h });
    page.cleanup();
  }
  pdf.destroy();
  out.setProducer('PDF Manager');
  onProgress?.(1);
  return out.save();
}

async function compressBytes(bytes, level, onProgress) {
  const { PDFDocument } = PDFLib;
  if (level === 'strong') return { out: await rasterizeAll(bytes, { dpi: 110, quality: 0.55 }, onProgress), note: 'pagine convertite in immagini' };
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  if (doc.isEncrypted) {
    // pdf-lib non sa riscrivere i PDF cifrati: unica strada è passare dalle immagini
    return { out: await rasterizeAll(bytes, { dpi: 130, quality: 0.65 }, onProgress), note: 'PDF protetto: pagine convertite in immagini' };
  }
  let note = '';
  if (level === 'medium') {
    const r = await recompressImages(doc, { maxDim: 1700, quality: 0.68 }, (f) => onProgress?.(f * 0.9));
    note = r.changed ? `${r.changed} immagin${r.changed === 1 ? 'e ottimizzata' : 'i ottimizzate'}` : r.total ? 'immagini già ottimizzate' : 'nessuna immagine';
  }
  stripMetadata(doc);
  const out = await doc.save({ useObjectStreams: true });
  onProgress?.(1);
  return { out, note };
}

async function addCompressFiles(files) {
  if (location.hash !== '#comprimi') location.hash = '#comprimi';
  for (const f of files) {
    if (!isPdfFile(f)) continue;
    const bytes = new Uint8Array(await f.arrayBuffer());
    comp.items.push({ id: comp.nextId++, name: f.name, bytes, status: 'wait' });
  }
  renderComp();
  runCompress();
}

async function runCompress() {
  if (comp.running) return;
  comp.running = true;
  try {
    for (;;) {
      const it = comp.items.find((x) => x.status === 'wait');
      if (!it) break;
      it.status = 'work'; it.progress = 0; it.level = comp.level;
      renderComp();
      try {
        const t0 = performance.now();
        const r = await compressBytes(it.bytes, it.level, (f) => {
          it.progress = f;
          const bar = $(`#crow-${it.id} .bar i`);
          if (bar) bar.style.width = Math.round(f * 100) + '%';
        });
        if (it.level !== comp.level || !comp.items.includes(it)) continue; // livello cambiato nel frattempo
        it.secs = (performance.now() - t0) / 1000;
        if (r.out.length < it.bytes.length * 0.99) { it.out = r.out; it.note = r.note; }
        else {
          it.out = it.bytes; it.noGain = true;
          it.note = it.level === 'strong' ? 'già ottimizzato: nessun guadagno' : `già ottimizzato · prova "${it.level === 'light' ? 'Consigliata' : 'Forte'}"`;
        }
        it.status = 'done';
      } catch (e) {
        console.error(e);
        it.status = 'err';
        it.note = e?.name === 'PasswordException' ? 'protetto da password' : 'non riesco a comprimerlo';
      }
      renderComp();
    }
  } finally {
    comp.running = false;
  }
}

function outNameFor(it) { return baseName(it.name) + '_compresso.pdf'; }

function renderComp() {
  const list = $('#compList');
  list.innerHTML = '';
  for (const it of comp.items) {
    const row = document.createElement('div');
    row.className = 'crow' + (it.shown ? '' : ' new');
    it.shown = true;
    row.id = 'crow-' + it.id;
    let info = `<span>${fmtSize(it.bytes.length)}</span>`;
    let act = '';
    if (it.status === 'done') {
      const pct = Math.round((1 - it.out.length / it.bytes.length) * 100);
      info = it.noGain
        ? `<span>${fmtSize(it.bytes.length)}</span><span class="saving none">0%</span><span>${it.note}</span>`
        : `<span>${fmtSize(it.bytes.length)}</span>${icon('arrow')}<b>${fmtSize(it.out.length)}</b><span class="saving">−${pct}%</span><span>${it.note}</span>`;
      act = `<button class="tbtn icon ghost" data-act="sign" title="Apri in Firma">${icon('sign')}</button>
             <button class="cta" data-act="dl">${icon('download')}<span>Scarica</span></button>`;
    } else if (it.status === 'err') {
      info += `<span class="saving none">errore</span><span>${it.note}</span>`;
    } else {
      info += `<span class="spin"></span><span>${it.status === 'work' ? 'compressione…' : 'in coda'}</span>`;
    }
    row.innerHTML = `${icon('compress')}
      <div class="cmain"><div class="cname"></div><div class="cinfo">${info}</div>
      ${it.status === 'work' || it.status === 'wait' ? `<div class="bar"><i style="width:${Math.round((it.progress || 0) * 100)}%"></i></div>` : ''}</div>
      <div class="cact">${act}<button class="tbtn icon ghost" data-act="rm" title="Togli">${icon('x')}</button></div>`;
    row.querySelector('.cname').textContent = it.name;
    row.querySelector('.cact').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.act === 'dl') downloadBlob(it.out, outNameFor(it));
      else if (b.dataset.act === 'rm') { comp.items = comp.items.filter((x) => x !== it); renderComp(); }
      else if (b.dataset.act === 'sign') openInEditor(it.out, outNameFor(it));
    });
    list.append(row);
  }
  const done = comp.items.filter((x) => x.status === 'done');
  $('#compressView').classList.toggle('has-items', comp.items.length > 0);
  $('#compFoot').hidden = comp.items.length === 0;
  $('#compZip').hidden = done.length < 2;
  if (done.length) {
    const a = done.reduce((n, x) => n + x.bytes.length, 0), b = done.reduce((n, x) => n + x.out.length, 0);
    $('#compTotal').innerHTML = `Totale: ${fmtSize(a)} → <b>${fmtSize(b)}</b> · risparmiati ${fmtSize(a - b)}`;
  } else $('#compTotal').textContent = '';
}


/* =================== OPZIONI (salvate nel browser) =================== */
const OPTS_KEY = 'pdfmanager.opts';
const opts = Object.assign({ size: 'a4', margin: '0', orient: 'auto', ifmt: 'jpg', dpi: '150' },
  (() => { try { return JSON.parse(localStorage.getItem(OPTS_KEY)) || {}; } catch { return {}; } })());

function bindOpts() {
  const paint = () => $$('.seg.opts').forEach((seg) => seg.querySelectorAll('button').forEach((b) =>
    b.classList.toggle('on', String(opts[seg.dataset.opt]) === b.dataset.v)));
  paint();
  $$('.seg.opts button').forEach((b) => b.addEventListener('click', () => {
    const key = b.closest('.seg').dataset.opt;
    if (String(opts[key]) === b.dataset.v) return;
    opts[key] = b.dataset.v;
    try { localStorage.setItem(OPTS_KEY, JSON.stringify(opts)); } catch {}
    paint();
    if (key === 'ifmt' || key === 'dpi') rerunConvert();
  }));
}

/* =================== CONVERTI: PDF -> IMMAGINI =================== */
const conv = { items: [], running: false, nextId: 1 };

function setConvDir(dir) {
  $('#convertView').dataset.dir = dir;
  $$('.conv-tab').forEach((t) => t.classList.toggle('on', t.dataset.dir === dir));
  try { localStorage.setItem('pdfmanager.convdir', dir); } catch {}
}

async function pdfToImages(bytes, name, { fmt, dpi }, onProgress) {
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  const files = [];
  const stem = baseName(name), pad = String(pdf.numPages).length;
  for (let i = 1; i <= pdf.numPages; i++) {
    onProgress?.((i - 1) / pdf.numPages);
    const page = await pdf.getPage(i);
    const v1 = page.getViewport({ scale: 1 });
    let scale = dpi / 72;
    const maxPx = 40e6;
    if (v1.width * v1.height * scale * scale > maxPx) scale = Math.sqrt(maxPx / (v1.width * v1.height));
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
    const data = await canvasToBytes(c, fmt === 'png' ? 'image/png' : 'image/jpeg', 0.92);
    files.push({ name: `${stem}_pagina_${String(i).padStart(Math.max(2, pad), '0')}.${fmt}`, data, w: c.width, h: c.height });
    c.width = c.height = 0;
    page.cleanup();
  }
  pdf.destroy();
  onProgress?.(1);
  return files;
}

async function addConvertFiles(files) {
  if (location.hash !== '#converti') location.hash = '#converti';
  setConvDir('pdf2img');
  for (const f of files) {
    if (!isPdfFile(f)) continue;
    conv.items.push({ id: conv.nextId++, name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), status: 'wait' });
  }
  renderConv();
  runConvert();
}

function rerunConvert() {
  conv.items.forEach((it) => { if (it.status !== 'err') { it.status = 'wait'; it.files = null; } });
  renderConv();
  runConvert();
}

async function runConvert() {
  if (conv.running) return;
  conv.running = true;
  try {
    for (;;) {
      const it = conv.items.find((x) => x.status === 'wait');
      if (!it) break;
      it.status = 'work'; it.progress = 0;
      const want = { fmt: opts.ifmt, dpi: +opts.dpi };
      it.key = want.fmt + want.dpi;
      renderConv();
      try {
        const files = await pdfToImages(it.bytes, it.name, want, (f) => {
          it.progress = f;
          const bar = $(`#vrow-${it.id} .bar i`);
          if (bar) bar.style.width = Math.round(f * 100) + '%';
        });
        if (!conv.items.includes(it) || it.key !== opts.ifmt + opts.dpi) continue;
        it.files = files; it.fmt = want.fmt; it.status = 'done';
      } catch (e) {
        console.error(e);
        it.status = 'err';
        it.note = e?.name === 'PasswordException' ? 'protetto da password' : 'non riesco a convertirlo';
      }
      renderConv();
    }
  } finally { conv.running = false; }
}

function renderConv() {
  const list = $('#convList');
  list.innerHTML = '';
  for (const it of conv.items) {
    const row = document.createElement('div');
    row.className = 'crow' + (it.shown ? '' : ' new');
    it.shown = true;
    row.id = 'vrow-' + it.id;
    let info = `<span>${fmtSize(it.bytes.length)}</span>`, act = '';
    if (it.status === 'done') {
      const tot = it.files.reduce((n, f) => n + f.data.length, 0);
      const n = it.files.length;
      info = `<span>${n} ${n === 1 ? 'immagine' : 'immagini'} ${it.fmt.toUpperCase()}</span><span>${it.files[0].w}×${it.files[0].h} px</span><span>${fmtSize(tot)}</span>`;
      act = `<button class="cta" data-act="dl">${icon(n === 1 ? 'download' : 'zip')}<span>${n === 1 ? 'Scarica' : 'Scarica ZIP'}</span></button>`;
    } else if (it.status === 'err') info += `<span class="saving none">errore</span><span>${it.note}</span>`;
    else info += `<span class="spin"></span><span>${it.status === 'work' ? 'conversione…' : 'in coda'}</span>`;
    row.innerHTML = `${icon('image')}
      <div class="cmain"><div class="cname"></div><div class="cinfo">${info}</div>
      ${it.status === 'work' || it.status === 'wait' ? `<div class="bar"><i style="width:${Math.round((it.progress || 0) * 100)}%"></i></div>` : ''}
      ${it.status === 'done' ? '<div class="conv-thumbs"></div>' : ''}</div>
      <div class="cact">${act}<button class="tbtn icon ghost" data-act="rm" title="Togli">${icon('x')}</button></div>`;
    row.querySelector('.cname').textContent = it.name;
    if (it.status === 'done') {
      const box = row.querySelector('.conv-thumbs');
      it.files.slice(0, 8).forEach((f) => {
        const img = document.createElement('img');
        f.url ||= URL.createObjectURL(new Blob([f.data], { type: f.name.endsWith('png') ? 'image/png' : 'image/jpeg' }));
        img.src = f.url; img.alt = f.name; img.title = 'Scarica ' + f.name;
        img.addEventListener('click', () => downloadBlob(f.data, f.name, 'image/' + (it.fmt === 'png' ? 'png' : 'jpeg')));
        box.append(img);
      });
      if (it.files.length > 8) box.insertAdjacentHTML('beforeend', `<span class="more">+${it.files.length - 8}</span>`);
    }
    row.querySelector('.cact').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.act === 'rm') {
        it.files?.forEach((f) => f.url && URL.revokeObjectURL(f.url));
        conv.items = conv.items.filter((x) => x !== it);
        renderConv();
      } else if (b.dataset.act === 'dl') {
        if (it.files.length === 1) downloadBlob(it.files[0].data, it.files[0].name, 'image/' + (it.fmt === 'png' ? 'png' : 'jpeg'));
        else downloadBlob(makeZip(it.files), baseName(it.name) + '_immagini.zip', 'application/zip');
      }
    });
    list.append(row);
  }
  $('#convertView').classList.toggle('has-items', conv.items.length > 0);
}

/* =================== passaggio tra strumenti =================== */
function openInEditor(bytes, name) {
  location.hash = '#firma';
  openPdf(new File([bytes], name, { type: 'application/pdf' }));
}

/* =================== eventi =================== */
function bindTools() {
  window.addEventListener('hashchange', routeFromHash);
  routeFromHash();

  const pick = (sel, fn) => $(sel).addEventListener('change', (e) => { const f = [...e.target.files]; e.target.value = ''; fn(f); });
  // card della home che portano a una delle due direzioni di Converti
  $$('[data-dir]').forEach((el) => el.addEventListener('click', () => setConvDir(el.dataset.dir)));
  setConvDir(localStorage.getItem('pdfmanager.convdir') || 'img2pdf');
  bindOpts();
  $$('.conv-tab').forEach((t) => t.addEventListener('click', () => setConvDir(t.dataset.dir)));
  $('#imgOptsBtn').addEventListener('click', (e) => { e.stopPropagation(); openPopover($('#imgOptsMenu'), e.currentTarget); });
  pick('#imgToPdfAdd', addMergeFiles);
  pick('#pdfToImgAdd', addConvertFiles);

  pick('#mergeAdd', addMergeFiles);
  pick('#mergeAdd2', addMergeFiles);
  pick('#compressAdd', addCompressFiles);

  // unisci: azioni
  $('#mergeDl').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
    if (!merge.pages.length) return;
    const name = mergedName();
    downloadBlob(await buildMerged(merge.pages), name);
    toast('PDF scaricato: ' + name);
  }));
  $('#mergeMenuBtn').addEventListener('click', (e) => { e.stopPropagation(); openPopover($('#mergeMenu'), e.currentTarget); });
  $('#mergeZip').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
    closePopovers();
    const files = [];
    const stem = baseName(mergedName(''));
    for (let i = 0; i < merge.pages.length; i++) {
      files.push({ name: `${stem}_pagina_${String(i + 1).padStart(2, '0')}.pdf`, data: await buildMerged([merge.pages[i]]) });
    }
    downloadBlob(makeZip(files), stem + '_pagine.zip', 'application/zip');
    toast(`ZIP con ${files.length} PDF scaricato`);
  }));
  $('#mergeToSign').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
    closePopovers();
    openInEditor(await buildMerged(merge.pages), mergedName());
  }));
  $('#mergeToCompress').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
    closePopovers();
    const bytes = await buildMerged(merge.pages);
    addCompressFiles([new File([bytes], mergedName(), { type: 'application/pdf' })]);
  }));
  $('#mergeClear').addEventListener('click', () => {
    closePopovers();
    merge.sources.clear(); merge.pages = []; merge.sel.clear();
    renderMerge();
  });
  $('#selRotate').addEventListener('click', () => rotatePages([...merge.sel]));
  $('#selDelete').addEventListener('click', () => deletePages([...merge.sel]));
  $('#selNone').addEventListener('click', () => { merge.sel.clear(); updateSelUI(); });
  $('#selExtract').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
    const pages = selectedInOrder();
    if (!pages.length) return;
    const name = mergedName('_estratto');
    downloadBlob(await buildMerged(pages), name);
    toast(`${pages.length} pagin${pages.length === 1 ? 'a estratta' : 'e estratte'}: ${name}`);
  }));

  // comprimi: livello
  $$('input[name="level"]').forEach((r) => r.addEventListener('change', () => {
    comp.level = r.value;
    // ricomprime con il nuovo livello quello che c'è già
    comp.items.forEach((it) => { if (it.status !== 'err') { it.status = 'wait'; it.out = null; it.noGain = false; } });
    renderComp();
    runCompress();
  }));
  $('#compZip').addEventListener('click', () => {
    const done = comp.items.filter((x) => x.status === 'done');
    downloadBlob(makeZip(done.map((it) => ({ name: outNameFor(it), data: it.out }))), 'pdf_compressi.zip', 'application/zip');
  });
  $('#compClear').addEventListener('click', () => { comp.items = []; renderComp(); });

  // tastiera nella sezione Unisci
  document.addEventListener('keydown', (e) => {
    if (document.body.dataset.mode !== 'merge' || isEditable(document.activeElement)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'a' && merge.pages.length) {
      e.preventDefault();
      merge.pages.forEach((p) => merge.sel.add(p.id));
      updateSelUI();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && merge.sel.size) {
      e.preventDefault();
      deletePages([...merge.sel]);
    } else if (e.key === 'Escape' && merge.sel.size) {
      merge.sel.clear(); updateSelUI();
    }
  });
}

bindTools();
