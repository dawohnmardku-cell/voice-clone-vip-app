// app.js — Ko Sai Voice Clone web version (VIP 1.1 + plain 1.0).
// Mirrors the Android app's MainActivity + VipClient + VoxCpmClient.
// Plain 1.0 mode: plain.html sets window.KS_PLAIN = true before this
// loads — no VIP gating, no VIP page, no free-piece check at all.
import { stretchWav, stretchPcm, encodeWav } from './timeStretch.js';

const PLAIN = !!window.KS_PLAIN;
const VIP_SERVER = 'https://voice-clone-vip-server.vercel.app';
const VOX_BASE = 'https://openbmb-voxcpm-demo.hf.space';
const FN_INDEX = 2;
const MAX_TEXT = 5000;
const CHUNK_LEN = 450;
const MAX_RECENTS = 50;
const DAY_MS = 86400000;
const CHAR_WARN_LEVELS = [15000, 10000, 5000];

const $ = (id) => document.getElementById(id);
const els = {};
['textInput','countText','statusText','genPreview','genProgressBar','genProgressText',
 'quotesText','selectedVoiceText','genBtn','saveBtn','playBtn','stopBtn','addVoiceBtn','recordVoiceBtn',
 'voiceFileInput','speedRow','speedCard','playRow','recentSection','recentList','voicesList',
 'homeScroll','vipPage','freeBadge','vipStatusLine','vipCodeInput','vipVerifyBtn','vipStatusText',
 'modalRoot','toast'].forEach((id) => { els[id] = $(id); });

// ---------------------------------------------------------------------------
// Small storage helpers
// ---------------------------------------------------------------------------
const store = {
  get(k, d = null) { try { const v = localStorage.getItem('vc_' + k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('vc_' + k, String(v)); } catch {} },
  del(k) { try { localStorage.removeItem('vc_' + k); } catch {} },
  getNum(k, d = 0) { const v = parseFloat(store.get(k, '')); return Number.isFinite(v) ? v : d; },
  getBool(k, d = false) { const v = store.get(k, ''); return v === '' ? d : v === 'true'; },
};

// IndexedDB: voices + recents (audio blobs).
let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const rq = indexedDB.open('voiceclone-web', 1);
    rq.onupgradeneeded = (e) => {
      const db = e.target.result;
      db.createObjectStore('voices', { keyPath: 'id' });
      db.createObjectStore('recents', { keyPath: 'id' });
    };
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
  return dbPromise;
}
async function idbAll(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const rq = tx.objectStore(storeName).getAll();
    rq.onsuccess = () => resolve(rq.result || []);
    rq.onerror = () => reject(rq.error);
  });
}
async function idbPut(storeName, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}
async function idbDel(storeName, id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}
function uid() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

// ---------------------------------------------------------------------------
// Toast + modal dialogs
// ---------------------------------------------------------------------------
let toastTimer = null;
function toast(msg) {
  const t = els.toast;
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3000);
}

function openModal({ title = '', bodyHTML = '', buttons = [], dismissable = true }) {
  const root = els.modalRoot;
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  const modal = document.createElement('div');
  modal.className = 'modal';
  if (title) { const h = document.createElement('h3'); h.textContent = title; modal.appendChild(h); }
  if (bodyHTML) { const b = document.createElement('div'); b.innerHTML = bodyHTML; modal.appendChild(b); }
  const row = document.createElement('div');
  row.className = 'row';
  const close = () => { backdrop.remove(); };
  for (const b of buttons) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = b.label;
    btn.className = b.class || 'btn-dark';
    btn.addEventListener('click', () => {
      const keep = b.onClick && b.onClick();
      if (keep !== false) close();
    });
    row.appendChild(btn);
  }
  if (buttons.length) modal.appendChild(row);
  backdrop.appendChild(modal);
  if (dismissable) backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  root.appendChild(backdrop);
  return { close, modal };
}

function confirmDialog(title, message, okLabel = 'ဖျက်မယ်', cancelLabel = 'မဖျက်ပါနဲ့') {
  return new Promise((resolve) => {
    const esc = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>');
    openModal({
      title,
      bodyHTML: `<p>${esc}</p>`,
      buttons: [
        { label: cancelLabel, class: 'btn-ghost', onClick: () => resolve(false) },
        { label: okLabel, class: 'btn-danger', onClick: () => resolve(true) },
      ],
    });
  });
}

function alertDialog(title, message, okLabel = 'OK') {
  return new Promise((resolve) => {
    const esc = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>');
    openModal({
      title,
      bodyHTML: `<p>${esc}</p>`,
      buttons: [{ label: okLabel, class: 'btn-blue', onClick: () => resolve() }],
    });
  });
}

function inputDialog(title, initialValue, hint, okLabel = 'သိမ်းမယ်', cancelLabel = 'မသိမ်းဘူး') {
  return new Promise((resolve) => {
    const { close, modal } = openModal({
      title,
      bodyHTML: '',
      buttons: [],
      dismissable: false,
    });
    const input = document.createElement('input');
    input.type = 'text';
    input.value = initialValue || '';
    input.placeholder = hint || '';
    modal.appendChild(input);
    const row = document.createElement('div');
    row.className = 'row';
    const cancel = document.createElement('button');
    cancel.type = 'button'; cancel.className = 'btn-ghost'; cancel.textContent = cancelLabel;
    cancel.addEventListener('click', () => { close(); resolve(null); });
    const ok = document.createElement('button');
    ok.type = 'button'; ok.className = 'btn-blue'; ok.textContent = okLabel;
    ok.addEventListener('click', () => { const v = input.value.trim(); close(); resolve(v); });
    row.appendChild(cancel); row.appendChild(ok);
    modal.appendChild(row);
    input.focus();
    input.select();
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok.click(); });
  });
}

// ---------------------------------------------------------------------------
// Audio helpers (Web Audio API)
// ---------------------------------------------------------------------------
let audioCtx = null;
function ensureCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

async function decodeToPcm(blob) {
  const ctx = ensureCtx();
  const buf = await blob.arrayBuffer();
  const audioBuf = await ctx.decodeAudioData(buf.slice(0));
  const ch0 = audioBuf.getChannelData(0);
  const n = ch0.length;
  const mono = new Int16Array(n);
  if (audioBuf.numberOfChannels > 1) {
    const ch1 = audioBuf.getChannelData(1);
    for (let i = 0; i < n; i++) mono[i] = Math.max(-32768, Math.min(32767, Math.round(((ch0[i] + ch1[i]) / 2) * 32767)));
  } else {
    for (let i = 0; i < n; i++) mono[i] = Math.max(-32768, Math.min(32767, Math.round(ch0[i] * 32767)));
  }
  return { samples: mono, sampleRate: audioBuf.sampleRate };
}

function pcmToAudioBuffer(ctx, samples, sampleRate) {
  const buf = ctx.createBuffer(1, samples.length, sampleRate);
  const out = buf.getChannelData(0);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] / 32768;
  return buf;
}

function audioBufferToPcm16(audioBuf) {
  const n = audioBuf.length;
  const out = new Int16Array(n);
  const ch0 = audioBuf.getChannelData(0);
  if (audioBuf.numberOfChannels > 1) {
    const ch1 = audioBuf.getChannelData(1);
    for (let i = 0; i < n; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(((ch0[i] + ch1[i]) / 2) * 32767)));
  } else {
    for (let i = 0; i < n; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(ch0[i] * 32767)));
  }
  return out;
}

// Linear-interpolation resample (mirrors WavUtils.resample).
function resample(samples, fromRate, toRate) {
  if (fromRate === toRate || samples.length === 0) return samples;
  const outLen = Math.round((samples.length * toRate) / fromRate);
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = (i * fromRate) / toRate;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = samples[Math.min(idx, samples.length - 1)];
    const b = samples[Math.min(idx + 1, samples.length - 1)];
    out[i] = Math.round(a + (b - a) * frac);
  }
  return out;
}

function mimeFor(name) {
  const n = (name || '').toLowerCase();
  if (n.endsWith('.mp3')) return 'audio/mpeg';
  if (n.endsWith('.m4a')) return 'audio/mp4';
  if (n.endsWith('.wav')) return 'audio/wav';
  if (n.endsWith('.ogg')) return 'audio/ogg';
  if (n.endsWith('.aac')) return 'audio/aac';
  if (n.endsWith('.webm')) return 'audio/webm';
  return 'application/octet-stream';
}

// ---------------------------------------------------------------------------
// Quotes slideshow (15 quotes from the app, random order, 6s each)
// ---------------------------------------------------------------------------
const QUOTES = [
  "too much knowledge maketh fool ဆိုတဲ့အတိုင်း\nသင်ယူရင်းနဲ့ပဲအချိန်မကုန်ပဲ များများအကောင်အထည်ဖော်ပါ။",
  "မင်းက အခု အလုပ်လုပ်ဖို့သတိဝင်လာပြီဖြစ်တဲ့အတွက်\nဘယ်သူ့ကိုမှ မင်းမလုပ်နိုင်ဘူးလို့ပြောခွင့်မပေးပါနဲ့။",
  "ကျရှုံးမှုတွေက ရွေးချယ်စရာ(၂)ခုပေးတယ်။\nလဲကျကျန်နေခဲ့မလား၊ ပြန်ထရပ်မလား။",
  "ဘယ်သူကမှ မင်းကိုလာမကယ်ဘူး။\nမင်းကိုယ်တိုင်ပဲ မင်းရဲ့သူရဲကောင်းဖြစ်ပါစေ။",
  "မင်းရဲ့အလုပ်ကို အားပေးမယ့်သူတစ်ယောက်ပဲရှိနေတာ အခြေအနေဆိုးတာမဟုတ်ဘူး။\nအဲဒီလိုပဲ တစ်ယောက်ချင်းစီကနေစုပြီး ပရိသတ်ဆိုတာရှိလာတာ။",
  "စိတ်ရဲ့ Powerနဲ့ အလုပ်ရဲ့Power\n၂ခုလုံး ထိပ်ဆုံးရောက်တဲ့နေ့က\nအောင်မြင်မှုလမ်းကြောင်းပေါ်ရောက်တဲ့နေ့။",
  "ဘာဖြစ်ချင်လဲဆိုတာကို အရင်ဆုံး တိတိကျကျ ရွေးချယ်ပါ။",
  "မနေ့ကထက် ဒီနေ့ ၁ဆပဲ ပိုတော်အောင်လုပ်နိုင်ရင်တောင်\nတစ်နှစ်ကြာတဲ့အခါ ၃၆၅ဆ ပိုတော်သွားပြီ။",
  "မင်းရဲ့ social mediaကို စာသင်ခန်းအဖြစ် ပြောင်းလိုက်ပါ။",
  "Skillတစ်ခုခုမှာ အာရုံစူးစိုက်ဖို့အတွက်\nတစ်နေ့ကိုအနဲဆုံးတစ်နာရီ အချိန်ပေးပါ။",
  "မင်းသင်ယူခဲ့တာတွေကိုလဲ ပြန်ဆန်းစစ်ရမယ်\nဘယ်ဟာတွေကအသုံးဝင်ခဲ့ပြီး ဘယ်ဟာတွေက အချိန်တွေ လေလွင့်ခဲ့တယ်ဆိုတာမျိုး။",
  "လူတိုင်းရဲ့ အစတိုင်းက စုတ်ပြတ်သတ်နေတာပဲ။\nမရှက်ပဲဆက်လုပ်ရဲတဲ့သူတွေပဲ နိုင်တာ။",
  "အဲဒီနယ်ပယ်မှာ တကယ်တော်တဲ့ လမ်းပြတစ်ယောက်ကိုရှာပါ။\nလမ်းပျောက်ရင်း ကုန်သွားမယ့်အချိန်တွေက ပိုက်ဆံထက် တန်ဖိုးရှိတယ်။",
  "စိတ်ဓာတ်ကျစရာတွေကြုံလာရင်\nငါဘာလို့အစပြုခဲ့လဲဆိုတာကို ပြန်စဥ်းစားပါ။",
  "အဆုံးထိမသွားနိုင်တဲ့ဘယ်သူမှ\nထိပ်ဆုံးမှာရောက်မနေဘူး။",
];
let lastQuoteIndex = -1;
function showNextQuote() {
  let next;
  do { next = Math.floor(Math.random() * QUOTES.length); } while (next === lastQuoteIndex);
  lastQuoteIndex = next;
  const el = els.quotesText;
  if (!el) return;
  el.style.opacity = 0;
  setTimeout(() => {
    el.textContent = '"' + QUOTES[next] + '"';
    el.style.opacity = 1;
  }, 300);
}

// ---------------------------------------------------------------------------
// Saved voices (IndexedDB, oldest first)
// ---------------------------------------------------------------------------
let voices = [];
let selectedVoiceId = store.get('selected_voice', '');
let refBlob = null;
let refName = 'voice.mp3';
let refMime = 'audio/mpeg';

async function loadVoices() {
  try {
    voices = await idbAll('voices');
    voices.sort((a, b) => a.time - b.time);
  } catch { voices = []; }
}

function findVoice(id) { return voices.find((v) => v.id === id) || null; }

function updateSelectedVoiceText() {
  const el = els.selectedVoiceText;
  if (!el) return;
  if (selectedVoiceId) {
    const v = findVoice(selectedVoiceId);
    el.textContent = 'ရွေးထားတာ: ' + (v ? v.name : selectedVoiceId);
    el.classList.remove('no');
    el.classList.add('ok');
  } else {
    el.textContent = 'အသံဖိုင် မရွေးရသေးပါ';
    el.classList.remove('ok');
    el.classList.add('no');
  }
}

async function selectVoice(v) {
  if (!v) return;
  try {
    refBlob = v.blob;
    refName = v.origName || 'voice.mp3';
    refMime = mimeFor(v.origName);
    selectedVoiceId = v.id;
    store.set('selected_voice', v.id);
  } catch {
    refBlob = null;
    selectedVoiceId = '';
    store.del('selected_voice');
    toast('အသံဖိုင် မတွေ့တော့ပါ။');
  }
  updateSelectedVoiceText();
  renderVoices();
}

function clearVoiceSelection() {
  refBlob = null;
  selectedVoiceId = '';
  store.del('selected_voice');
  updateSelectedVoiceText();
}

async function restoreSelectedVoice() {
  if (!selectedVoiceId) { updateSelectedVoiceText(); return; }
  const v = findVoice(selectedVoiceId);
  if (!v) { clearVoiceSelection(); return; }
  refBlob = v.blob;
  refName = v.origName || 'voice.mp3';
  refMime = mimeFor(v.origName);
  updateSelectedVoiceText();
}

async function addVoice(blob, origName, name) {
  if (!blob) return;
  const v = { id: uid(), name, origName, mime: mimeFor(origName), blob, time: Date.now() };
  try {
    await idbPut('voices', v);
    voices.push(v);
    voices.sort((a, b) => a.time - b.time);
    renderVoices();
  } catch (e) {
    toast('အသံ သိမ်းမရခဲ့ပါ: ' + (e && e.message ? e.message : e));
  }
}

async function deleteVoice(item) {
  if (!item) return;
  if (item.id === previewingVoiceId) stopPreview();
  if (item.id === selectedVoiceId) clearVoiceSelection();
  await idbDel('voices', item.id);
  voices = voices.filter((v) => v.id !== item.id);
  renderVoices();
}

function renderVoices() {
  const list = els.voicesList;
  if (!list) return;
  list.innerHTML = '';
  for (const item of voices) {
    const box = document.createElement('div');
    box.className = 'item';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = item.name;
    box.appendChild(name);
    const file = document.createElement('div');
    file.className = 'sub';
    file.textContent = item.origName;
    box.appendChild(file);
    const row = document.createElement('div');
    row.className = 'row';
    const preview = document.createElement('button');
    preview.type = 'button';
    preview.className = 'btn-dark small-btn';
    preview.textContent = '▶';
    preview.addEventListener('click', () => togglePreview(item, preview));
    row.appendChild(preview);
    const selected = item.id === selectedVoiceId;
    const sel = document.createElement('button');
    sel.type = 'button';
    sel.className = 'btn-dark small-btn';
    sel.textContent = selected ? '✓ ရွေးထားပြီးသား' : 'ရွေးချယ်မည်';
    sel.disabled = selected;
    sel.addEventListener('click', () => selectVoice(item));
    row.appendChild(sel);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn-dark small-btn danger';
    del.textContent = '🗑 ဖျက်';
    del.addEventListener('click', async () => {
      const ok = await confirmDialog('ဖျက်မလား', 'ဒီအသံကို ဖျက်မလား။\n' + item.name);
      if (ok) deleteVoice(item);
    });
    row.appendChild(del);
    box.appendChild(row);
    list.appendChild(box);
  }
}

// --- Voice preview (plain playback, tap again to stop) ---
let previewCtx = null;
let previewSource = null;
let previewingVoiceId = null;
let previewBtnEl = null;

function stopPreview() {
  try { if (previewSource) previewSource.stop(); } catch {}
  previewSource = null;
  previewingVoiceId = null;
  if (previewBtnEl) { previewBtnEl.textContent = '▶'; previewBtnEl = null; }
}

async function playAudioBuffer(buf, onEnd) {
  const ctx = ensureCtx();
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.onended = () => { if (onEnd) onEnd(); };
  src.start(0);
  return src;
}

async function togglePreview(item, btn) {
  if (item.id === previewingVoiceId) { stopPreview(); return; }
  stopPreview();
  try {
    const { samples, sampleRate } = await decodeToPcm(item.blob);
    const ctx = ensureCtx();
    const buf = pcmToAudioBuffer(ctx, samples, sampleRate);
    previewingVoiceId = item.id;
    previewBtnEl = btn;
    btn.textContent = '⏹';
    previewSource = await playAudioBuffer(buf, () => {
      if (previewingVoiceId === item.id) stopPreview();
    });
  } catch (e) {
    stopPreview();
    toast('ဖွင့်လို့မရပါ: ' + (e && e.message ? e.message : e));
  }
}

// --- Speed preview: the selected reference voice at a speed (WSOLA) ---
async function previewVoiceAtSpeed(rate) {
  stopPreview();
  if (!selectedVoiceId) { setStatus('အသံအရင် ရွေးပါ'); return; }
  const v = findVoice(selectedVoiceId);
  if (!v) { setStatus('အသံအရင် ရွေးပါ'); return; }
  try {
    const { samples, sampleRate } = await decodeToPcm(v.blob);
    let buf;
    const ctx = ensureCtx();
    if (rate === 1.0) {
      buf = pcmToAudioBuffer(ctx, samples, sampleRate);
    } else {
      const stretched = stretchPcm(samples, rate);
      buf = pcmToAudioBuffer(ctx, stretched, sampleRate);
    }
    previewingVoiceId = v.id;
    previewSource = await playAudioBuffer(buf, () => {
      if (previewingVoiceId === v.id) stopPreview();
    });
  } catch (e) {
    stopPreview();
    toast('ဖွင့်လို့မရပါ: ' + (e && e.message ? e.message : e));
  }
}

// --- Add a voice from a file ---
async function handleVoiceFile(file) {
  if (!file) return;
  const base = file.name.replace(/\.[^.]*$/, '') || file.name;
  const name = await inputDialog('အသံအမည် ပေးပါ', base, 'ဥပမာ Recap Voice 1');
  if (name === null) return;
  await addVoice(file, file.name, name || base);
}

// --- Record a voice with the microphone (captured as WAV) ---
let recStream = null;
let recNodes = null;
let recChunks = [];
let recStart = 0;
let recTimer = null;

async function startRecording() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    toast('မိုက်ခရိုဖုန်း ဖွင့်လို့မရပါ: ' + (e && e.message ? e.message : e));
    return;
  }
  const ctx = ensureCtx();
  const src = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  src.connect(proc);
  proc.connect(mute);
  mute.connect(ctx.destination);
  recChunks = [];
  proc.onaudioprocess = (e) => { recChunks.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
  recStream = stream;
  recNodes = { src, proc, mute };
  recStart = Date.now();
  const { close, modal } = openModal({ title: 'အသံသွင်းနေပါတယ်', bodyHTML: '', buttons: [], dismissable: false });
  const line = document.createElement('p');
  line.innerHTML = '<span class="rec-dot"></span><span id="recTime">0:00</span>';
  modal.appendChild(line);
  recTimer = setInterval(() => {
    const s = Math.floor((Date.now() - recStart) / 1000);
    const t = document.getElementById('recTime');
    if (t) t.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }, 500);
  const row = document.createElement('div');
  row.className = 'row';
  const stop = document.createElement('button');
  stop.type = 'button';
  stop.className = 'btn-danger';
  stop.textContent = '⏹ ရပ်မယ်';
  stop.addEventListener('click', async () => {
    clearInterval(recTimer);
    close();
    await finishRecording();
  });
  row.appendChild(stop);
  modal.appendChild(row);
}

async function finishRecording() {
  try {
    if (recNodes) {
      try { recNodes.proc.disconnect(); recNodes.src.disconnect(); recNodes.mute.disconnect(); } catch {}
      recNodes.proc.onaudioprocess = null;
    }
    if (recStream) recStream.getTracks().forEach((t) => t.stop());
  } catch {}
  recStream = null;
  recNodes = null;
  const ctx = ensureCtx();
  let total = 0;
  for (const c of recChunks) total += c.length;
  if (total < ctx.sampleRate / 2) { toast('အသံ တိုလွန်းပါတယ်။'); return; }
  const pcm = new Int16Array(total);
  let off = 0;
  for (const c of recChunks) {
    for (let i = 0; i < c.length; i++) pcm[off + i] = Math.max(-32768, Math.min(32767, Math.round(c[i] * 32767)));
    off += c.length;
  }
  const wavBytes = encodeWav(pcm, ctx.sampleRate);
  const blob = new Blob([wavBytes], { type: 'audio/wav' });
  const name = await inputDialog('အသံအမည် ပေးပါ', 'My Voice', 'ဥပမာ Recap Voice 1');
  if (name === null) return;
  await addVoice(blob, 'recording.wav', name || 'My Voice');
}

// ---------------------------------------------------------------------------
// Status / progress
// ---------------------------------------------------------------------------
function setStatus(text) { if (els.statusText) els.statusText.textContent = text || ''; }
function setGenProgress(pct) {
  if (els.genProgressBar) els.genProgressBar.value = pct;
  if (els.genProgressText) els.genProgressText.textContent = pct + '% ပြီးပါပြီ';
}

// ---------------------------------------------------------------------------
// Speed pills (chosen BEFORE generation; preview the voice at that speed)
// ---------------------------------------------------------------------------
let selectedRate = parseFloat(store.get('selected_rate', '1')) || 1.0;
if (![0.8, 0.9, 1.0, 1.1, 1.2].includes(selectedRate)) selectedRate = 1.0;

function paintSpeedPills() {
  document.querySelectorAll('.speed-pill').forEach((b) => {
    b.classList.toggle('selected', parseFloat(b.dataset.rate) === selectedRate);
  });
}
function selectSpeed(rate) {
  selectedRate = rate;
  store.set('selected_rate', String(rate));
  paintSpeedPills();
  previewVoiceAtSpeed(rate);
}

// ---------------------------------------------------------------------------
// Playback (Play / Pause / Stop) of the current audio
// ---------------------------------------------------------------------------
let lastWav = null;          // Uint8Array (WAV bytes) of the current audio
let lastWavBuffer = null;    // AudioBuffer of the current audio
let playSource = null;
let playOffset = 0;
let playStartedAt = 0;
let playStopping = false;
let currentRecentId = null;

function restoreAudioControls() {
  if (lastWav) {
    els.playRow.classList.remove('hidden');
    els.saveBtn.classList.remove('hidden');
    els.speedRow.closest('#speedCard').classList.add('hidden');
  } else {
    els.playRow.classList.add('hidden');
    els.saveBtn.classList.add('hidden');
    els.speedRow.closest('#speedCard').classList.remove('hidden');
  }
}

function playCurrent(offset = 0) {
  if (!lastWavBuffer) return;
  const ctx = ensureCtx();
  stopPlaySource();
  const src = ctx.createBufferSource();
  src.buffer = lastWavBuffer;
  src.connect(ctx.destination);
  src.onended = () => {
    if (playSource === src && !playStopping) {
      playSource = null;
      playOffset = 0;
      els.playBtn.textContent = '▶ နားထောင်မယ်';
    }
  };
  playStopping = false;
  src.start(0, Math.min(offset, lastWavBuffer.duration - 0.05));
  playSource = src;
  playStartedAt = ctx.currentTime;
  playOffset = offset;
  els.playBtn.textContent = '⏸ ခနရပ်';
  toast('ဖွင့်နေပါတယ်…');
}

function stopPlaySource() {
  if (playSource) {
    playStopping = true;
    try { playSource.stop(); } catch {}
    playSource = null;
  }
}

function stopPlayback() {
  stopPlaySource();
  playOffset = 0;
  if (els.playBtn) els.playBtn.textContent = '▶ နားထောင်မယ်';
}

function togglePlay() {
  if (!lastWav) return;
  const ctx = ensureCtx();
  if (playSource) {
    // Playing -> pause (keeps position).
    playOffset = playOffset + (ctx.currentTime - playStartedAt);
    stopPlaySource();
    els.playBtn.textContent = '▶ ဆက်နားထောင်မယ်';
  } else if (playOffset > 0) {
    playCurrent(playOffset);
  } else {
    playCurrent(0);
  }
}

async function loadWavForPlayback(wavBytes) {
  const ctx = ensureCtx();
  const audioBuf = await ctx.decodeAudioData(wavBytes.slice(0).buffer);
  lastWav = wavBytes;
  lastWavBuffer = audioBuf;
}

// ---------------------------------------------------------------------------
// Save (download the audio exactly as produced; name = exact save time)
// ---------------------------------------------------------------------------
function saveFileName() {
  const d = new Date();
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const year = d.getFullYear();
  const mon = months[d.getMonth()];
  const day = String(d.getDate()).padStart(2, '0');
  let h = d.getHours() % 12;
  if (h === 0) h = 12;
  const hh = String(h).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ampm = d.getHours() < 12 ? 'am' : 'pm';
  return `${year} ${mon}${day} ${hh}:${mm}${ampm}.wav`;
}
function formatRecentTime(millis) {
  const d = new Date(millis);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const year = d.getFullYear();
  const mon = months[d.getMonth()];
  const day = String(d.getDate()).padStart(2, '0');
  let h = d.getHours() % 12;
  if (h === 0) h = 12;
  const hh = String(h).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ampm = d.getHours() < 12 ? 'am' : 'pm';
  return `${year} ${mon}${day} ${hh}:${mm}${ampm}`;
}

let saveRunning = false;
async function saveWavDownload(wavBytes) {
  if (!wavBytes || wavBytes.length <= 44) {
    setStatus('သိမ်းစရာ အသံ မရှိသေးပါ။');
    return;
  }
  if (saveRunning) { toast('သိမ်းနေတုန်းပါ ခဏစောင့်ပါ။'); return; }
  saveRunning = true;
  try {
    const name = saveFileName();
    const blob = new Blob([wavBytes], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    setStatus('သိမ်းပြီးပါပြီ — Downloads ထဲမှာ ' + name + ' လို့ ရှိပါတယ်။');
    await alertDialog('သိမ်းပြီးပါပြီ', 'Downloads ထဲမှာ ' + name + ' လို့ ရှိပါတယ်။');
  } finally {
    saveRunning = false;
  }
}

// ---------------------------------------------------------------------------
// Recents (IndexedDB, cap 50, newest first)
// ---------------------------------------------------------------------------
let recents = [];

async function loadRecents() {
  try {
    recents = await idbAll('recents');
    recents.sort((a, b) => b.time - a.time);
  } catch { recents = []; }
}

async function addRecent(wavBytes, text) {
  if (!wavBytes || !text) return;
  try {
    const now = Date.now();
    const item = { id: uid(), text, time: now, blob: new Blob([wavBytes], { type: 'audio/wav' }) };
    await idbPut('recents', item);
    recents.unshift(item);
    while (recents.length > MAX_RECENTS) {
      const old = recents.pop();
      await idbDel('recents', old.id);
    }
    renderRecents();
  } catch {}
}

async function deleteRecent(item) {
  if (!item) return;
  if (item.id === currentRecentId) {
    stopPlayback();
    lastWav = null;
    lastWavBuffer = null;
    currentRecentId = null;
    restoreAudioControls();
  }
  await idbDel('recents', item.id);
  recents = recents.filter((r) => r.id !== item.id);
  renderRecents();
}

function renderRecents() {
  const section = els.recentSection;
  const list = els.recentList;
  if (!section || !list) return;
  list.innerHTML = '';
  if (recents.length === 0) { section.classList.add('hidden'); return; }
  section.classList.remove('hidden');
  for (const item of recents) {
    const box = document.createElement('div');
    box.className = 'item';
    let first = item.text.replace(/\r/g, '').trim();
    const nl = first.indexOf('\n');
    if (nl >= 0) first = first.substring(0, nl);
    if (first.length > 40) first = first.substring(0, 40) + '…';
    const title = document.createElement('div');
    title.className = 'sub';
    title.style.color = '#fff';
    title.style.fontSize = '14px';
    title.textContent = first + '\n' + formatRecentTime(item.time);
    box.appendChild(title);
    const row = document.createElement('div');
    row.className = 'row';
    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'btn-dark small-btn';
    play.textContent = '▶ နားထောင်မယ်';
    play.addEventListener('click', async () => {
      try {
        const bytes = new Uint8Array(await item.blob.arrayBuffer());
        await loadWavForPlayback(bytes);
        currentRecentId = item.id;
        els.textInput.value = item.text;
        updateCount();
        els.playRow.classList.remove('hidden');
        els.saveBtn.classList.remove('hidden');
        els.speedRow.closest('#speedCard').classList.add('hidden');
        playCurrent(0);
      } catch {
        toast('အသံဖိုင် မတွေ့တော့ပါ။');
      }
    });
    row.appendChild(play);
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'btn-dark small-btn';
    save.textContent = '💾 အသံသိမ်းမယ်';
    save.addEventListener('click', async () => {
      try {
        const bytes = new Uint8Array(await item.blob.arrayBuffer());
        await saveWavDownload(bytes);
      } catch {
        toast('အသံဖိုင် မတွေ့တော့ပါ။');
      }
    });
    row.appendChild(save);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn-dark small-btn danger';
    del.textContent = '🗑 ဖျက်';
    del.addEventListener('click', async () => {
      const ok = await confirmDialog('ဖျက်မလား', 'ဒီ project ကို ဖျက်မလား။\n' + first);
      if (ok) deleteRecent(item);
    });
    row.appendChild(del);
    box.appendChild(row);
    list.appendChild(box);
  }
}

// ---------------------------------------------------------------------------
// Text splitting + VoxCPM Gradio client (mirrors VoxCpmClient.java)
// ---------------------------------------------------------------------------
function splitText(text, maxLen) {
  const t = text.replace(/\r\n/g, '\n');
  const sentences = t.split(/(?<=[။.!?\n])\s+/);
  const chunks = [];
  let cur = '';
  for (const s of sentences) {
    if (!s) continue;
    if (s.length > maxLen) {
      if (cur.trim()) { chunks.push(cur.trim()); cur = ''; }
      for (let i = 0; i < s.length; i += maxLen) chunks.push(s.substring(i, Math.min(i + maxLen, s.length)));
      continue;
    }
    const joined = (cur + ' ' + s).trim();
    if (joined.length > maxLen) {
      if (cur.trim()) chunks.push(cur.trim());
      cur = s;
    } else {
      cur = joined;
    }
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

function previewOf(chunk) {
  let t = chunk.replace(/\r/g, '').trim();
  const nl1 = t.indexOf('\n');
  if (nl1 >= 0) {
    const nl2 = t.indexOf('\n', nl1 + 1);
    if (nl2 >= 0) t = t.substring(0, nl2);
  }
  if (t.length > 120) t = t.substring(0, 120) + '…';
  return t;
}

function timeoutSignal(ms) {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
}

function randomHash() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 11; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}

async function uploadReference(blob, fileName) {
  const fd = new FormData();
  fd.append('files', blob, fileName);
  const r = await fetch(VOX_BASE + '/gradio_api/upload', {
    method: 'POST', body: fd, signal: timeoutSignal(120000),
  });
  if (!r.ok) throw new Error('Upload failed (' + r.status + ')');
  const arr = await r.json();
  if (!arr || arr.length === 0) throw new Error('Upload returned no path');
  const first = arr[0];
  return typeof first === 'string' ? first : first.path;
}

async function generateChunk(text, control, refBlob, refName) {
  const refPath = await uploadReference(refBlob, refName);
  const sessionHash = randomHash();
  const payload = {
    data: [text, control || '', { path: refPath, meta: { _type: 'gradio.FileData' } }, false, '', 2, false, false],
    event_data: null,
    fn_index: FN_INDEX,
    session_hash: sessionHash,
  };
  const join = await fetch(VOX_BASE + '/gradio_api/queue/join', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: timeoutSignal(60000),
  });
  if (!join.ok) throw new Error('Server busy / join failed (' + join.status + ')');

  const resp = await fetch(VOX_BASE + '/gradio_api/queue/data?session_hash=' + encodeURIComponent(sessionHash), {
    headers: { Accept: 'text/event-stream' },
    signal: timeoutSignal(300000),
  });
  if (!resp.ok || !resp.body) throw new Error('Server stream failed');
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let resultUrl = null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const json = line.slice(5).trim();
        if (!json) continue;
        let msg;
        try { msg = JSON.parse(json); } catch { continue; }
        if (msg.msg === 'process_completed') {
          if (!msg.success) {
            const err = (msg.output && msg.output.error) || 'generation failed';
            throw new Error('Server error: ' + err);
          }
          const d = msg.output && msg.output.data;
          if (!d || d.length === 0) throw new Error('No audio returned');
          const f = d[0];
          let url = f.url || '';
          if (!url) {
            const p = f.path || '';
            if (!p) throw new Error('No audio URL returned');
            url = VOX_BASE + '/gradio_api/file=' + p;
          }
          if (url.startsWith('/')) url = VOX_BASE + url;
          resultUrl = url;
          break;
        }
      }
      if (resultUrl) break;
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }
  if (!resultUrl) throw new Error('Server stream ended without a result');
  const dl = await fetch(resultUrl, { signal: timeoutSignal(120000) });
  if (!dl.ok) throw new Error('Audio download failed (' + dl.status + ')');
  return await dl.arrayBuffer();
}

async function joinChunksToWav(mp3Buffers) {
  const ctx = ensureCtx();
  const decoded = [];
  for (const b of mp3Buffers) {
    const audioBuf = await ctx.decodeAudioData(b.slice(0));
    decoded.push({ samples: audioBufferToPcm16(audioBuf), rate: audioBuf.sampleRate });
  }
  if (decoded.length === 0) throw new Error('No audio chunks');
  const rate = decoded[0].rate;
  let total = 0;
  const parts = decoded.map((d) => {
    const s = resample(d.samples, d.rate, rate);
    total += s.length;
    return s;
  });
  const all = new Int16Array(total);
  let off = 0;
  for (const s of parts) { all.set(s, off); off += s.length; }
  return encodeWav(all, rate);
}

// ---------------------------------------------------------------------------
// Generation (resumable, mirrors runDirectFrom / startDirectGeneration)
// ---------------------------------------------------------------------------
let directChunks = [];
let directAudios = [];
let directFailedIndex = -1;
let directRunning = false;
let directText = '';
let directControl = '';

async function startDirectGeneration() {
  if (!PLAIN) {
    if (!vipActive && (!freeAvailable || vipLocked)) {
      setVipLocked(true);
      applyAccessState();
      return;
    }
    if (vipActive && (vipRemaining <= 0 || vipExpiry <= Date.now())) {
      vipActive = false;
      setVipLocked(true);
      applyAccessState();
      return;
    }
  }
  if (!refBlob) { setStatus('အသံအရင် ရွေးပါ'); return; }
  const text = els.textInput.value.trim();
  if (!text) { setStatus('စာသားကို ရိုက်ထည့်ပါ။'); return; }
  stopPlayback();
  stopPreview();
  els.genBtn.disabled = true;
  els.saveBtn.classList.add('hidden');
  els.playRow.classList.add('hidden');
  els.speedRow.closest('#speedCard').classList.remove('hidden');
  setStatus('Server နဲ့ ချိတ်ဆက်နေပါတယ်…');
  setGenProgress(0);
  directText = text;
  directControl = '';
  directChunks = splitText(text, CHUNK_LEN);
  directAudios = new Array(directChunks.length).fill(null);
  directFailedIndex = -1;
  await runDirectFrom(0);
}

async function runDirectFrom(from) {
  if (directRunning) return;
  if (!directChunks || !directAudios) return;
  directRunning = true;
  const n = directChunks.length;
  try {
    for (let i = from; i < n; i++) {
      setStatus('အပိုင်း ' + (i + 1) + ' / ' + n + ' ထုတ်နေပါတယ်…');
      if (els.genPreview) els.genPreview.textContent = previewOf(directChunks[i]);
      setGenProgress(Math.trunc((i * 100) / n));
      try {
        const mp3 = await generateChunk(directChunks[i], directControl, refBlob, refName);
        directAudios[i] = mp3;
        if (vipActive) deductForChunk(directChunks[i].length);
      } catch (e) {
        directFailedIndex = i;
        directRunning = false;
        showResumeDialog();
        return;
      }
    }
    let wavBytes;
    try {
      wavBytes = await joinChunksToWav(directAudios);
    } catch (e) {
      directRunning = false;
      directChunks = [];
      directAudios = [];
      directFailedIndex = -1;
      setStatus('အသံဆက်လို့မရခဲ့ပါ။');
      setGenProgress(0);
      els.genBtn.disabled = false;
      restoreAudioControls();
      return;
    }
    try {
      if (selectedRate !== 1.0) {
        setStatus('အသံကို ရွေးထားတဲ့ speed နဲ့ ပြင်နေပါတယ်။');
        wavBytes = stretchWav(wavBytes, selectedRate);
      }
    } catch (e) {
      directRunning = false;
      directChunks = [];
      directAudios = [];
      directFailedIndex = -1;
      setStatus('speed ချိန်လို့ မရခဲ့ပါ။ ထပ်ကြိုးစားပါ။');
      setGenProgress(0);
      els.genBtn.disabled = false;
      restoreAudioControls();
      return;
    }
    await loadWavForPlayback(wavBytes);
    currentRecentId = null;
    await addRecent(wavBytes, directText);
    const usedFreePiece = !PLAIN && !vipActive;
    directRunning = false;
    directChunks = [];
    directAudios = [];
    directFailedIndex = -1;
    els.playRow.classList.remove('hidden');
    els.saveBtn.classList.remove('hidden');
    els.speedRow.closest('#speedCard').classList.add('hidden');
    setStatus('ပြီးပါပြီ။ နားထောင်ပြီး အောက်က သိမ်းမယ် ခလုတ်နဲ့ Downloads ထဲမှာ သိမ်းနိုင်ပါပြီ။');
    setGenProgress(100);
    els.genBtn.disabled = false;
    if (usedFreePiece) {
      markFreeUsed();
    } else if (vipActive) {
      updateVipStatusLine();
      maybeShowCharWarning();
    }
  } catch (e) {
    directRunning = false;
    directChunks = [];
    directAudios = [];
    directFailedIndex = -1;
    setStatus('အသံဆက်လို့မရခဲ့ပါ။');
    setGenProgress(0);
    els.genBtn.disabled = false;
    restoreAudioControls();
  }
}

function showResumeDialog() {
  openModal({
    title: '',
    bodyHTML: '<div class="big">Server မအားလပ်သေးပါ။</div><div class="small">ထပ်မံကြိုးစားရန်ကို အကြိမ်ကြိမ်နှိပ်နေပါ။</div>',
    buttons: [
      {
        label: 'ထွက်ရန်',
        class: 'btn-ghost',
        onClick: () => {
          directChunks = [];
          directAudios = [];
          directFailedIndex = -1;
          directRunning = false;
          setGenProgress(0);
          setStatus('');
          els.genBtn.disabled = false;
          restoreAudioControls();
        },
      },
      {
        label: 'ထပ်မံကြိုးစားရန်',
        class: 'btn-blue',
        onClick: () => {
          const from = directFailedIndex;
          directFailedIndex = -1;
          runDirectFrom(from);
        },
      },
    ],
    dismissable: false,
  });
}

// ---------------------------------------------------------------------------
// VIP (v1.1 only — skipped entirely in plain 1.0 mode)
// Mirrors VipClient.java + the VIP flow in MainActivity.java.
// The server may be unreachable: every failure falls back to the locally
// cached values, so a sleeping server never blocks the page.
// ---------------------------------------------------------------------------
let vipActive = false;
let vipLocked = store.getBool('vip_locked', false);
let vipRemaining = store.getNum('vip_remaining', 0);
let vipExpiry = store.getNum('vip_expiry', 0);
let freeAvailable = true;
let accessChecked = false;
let deviceId = store.get('device_id', '');
if (!deviceId) {
  deviceId = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : uid() + '-' + uid();
  store.set('device_id', deviceId);
}

async function vipPost(path, body, timeoutMs = 30000, allowRetry = true) {
  // Server sleeps when idle (Vercel + Neon wake on first call) — retry once
  // after a short wait so a cold start does not look like a dead server.
  // Deduct must never be retried (a lost response would double-count chars).
  const attempts = allowRetry ? 2 : 1;
  for (let i = 0; i < attempts; i++) {
    try {
      const r = await fetch(VIP_SERVER + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: timeoutSignal(timeoutMs),
      });
      if (r.ok) return await r.json();
    } catch {
      // network error or timeout — retry below if allowed
    }
    if (i + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, 4000));
  }
  return null;
}

function parseExpiry(o) {
  for (const k of ['expiry', 'expires_at', 'expires', 'expiry_ms']) {
    if (!(k in o)) continue;
    const v = o[k];
    if (typeof v === 'number') {
      let n = v;
      if (n > 0 && n < 1000000000000) n *= 1000;
      return n;
    }
    const s = String(v).trim();
    if (!s) continue;
    const num = Number(s);
    if (Number.isFinite(num) && s !== '') {
      let n = num;
      if (n > 0 && n < 1000000000000) n *= 1000;
      return n;
    }
    const t = Date.parse(s);
    if (Number.isFinite(t)) return t;
  }
  return 0;
}

async function vipFreeStatus() {
  const o = await vipPost('/api/free_status', { device_id: deviceId });
  if (o === null) return null;
  if ('free_available' in o) return !!o.free_available;
  if ('free' in o) return !!o.free;
  if ('free_used' in o) return !o.free_used;
  if ('used' in o) return !o.used;
  if ('available' in o) return !!o.available;
  return null;
}

async function vipUseFree() {
  const o = await vipPost('/api/use_free', { device_id: deviceId });
  return o !== null;
}

async function vipVerify(code) {
  const r = { ok: false, reached: false, remaining: 0, expiry: 0, error: null };
  const o = await vipPost('/api/verify', { code }, 75000);
  if (o === null) return r;
  r.reached = true;
  r.ok = !!(o.ok !== undefined ? o.ok : o.valid);
  if (o.error) r.error = o.error;
  else if (o.reason) r.error = o.reason;
  if (r.ok) {
    const rem = ['remaining', 'remaining_chars', 'chars', 'chars_left']
      .map((k) => o[k]).find((v) => typeof v === 'number');
    r.remaining = rem !== undefined && rem >= 0 ? rem : 0;
    r.expiry = parseExpiry(o);
  }
  return r;
}

async function vipDeduct(code, chars) {
  const o = await vipPost('/api/deduct', { code, chars }, 30000, false);
  if (o === null) return null;
  const rem = ['remaining', 'remaining_chars', 'chars', 'chars_left']
    .map((k) => o[k]).find((v) => typeof v === 'number');
  return rem !== undefined && rem >= 0 ? rem : null;
}

function daysRemaining(expiry) {
  const diff = expiry - Date.now();
  if (diff <= 0) return 0;
  return Math.ceil(diff / DAY_MS);
}

function vipStatusLineText() {
  return 'VIP • စာလုံး ' + vipRemaining + ' လုံး ကျန် • ' + daysRemaining(vipExpiry) + ' ရက် ကျန်';
}

function updateVipStatusLine() {
  if (els.vipStatusLine) els.vipStatusLine.textContent = vipStatusLineText();
}

function setVipLocked(locked) {
  vipLocked = locked;
  store.set('vip_locked', locked ? 'true' : 'false');
}

function applyAccessState() {
  const home = els.homeScroll;
  const vip = els.vipPage;
  if (PLAIN) {
    if (home) home.classList.remove('hidden');
    if (vip) vip.classList.remove('show');
    return;
  }
  if (vipActive) {
    if (home) home.classList.remove('hidden');
    if (vip) vip.classList.remove('show');
    if (els.freeBadge) els.freeBadge.classList.add('hidden');
    if (els.vipStatusLine) {
      els.vipStatusLine.classList.remove('hidden');
      updateVipStatusLine();
    }
  } else if (vipLocked) {
    if (home) home.classList.add('hidden');
    if (vip) vip.classList.add('show');
    if (els.freeBadge) els.freeBadge.classList.add('hidden');
    if (els.vipStatusLine) els.vipStatusLine.classList.add('hidden');
  } else {
    if (home) home.classList.remove('hidden');
    if (vip) vip.classList.remove('show');
    if (els.freeBadge) els.freeBadge.classList.toggle('hidden', !freeAvailable);
    if (els.vipStatusLine) els.vipStatusLine.classList.add('hidden');
  }
}

function cacheVerifiedQuota(remaining, expiry) {
  const oldExpiry = store.getNum('vip_expiry', 0);
  store.set('vip_remaining', remaining);
  store.set('vip_expiry', expiry);
  if (oldExpiry !== expiry) {
    store.set('vip_warn_time_day', -1);
    store.set('vip_warn_char_level', 0);
  }
}

function clearVipCache() {
  store.del('vip_code');
  store.del('vip_remaining');
  store.del('vip_expiry');
  store.del('vip_pending_deduct');
  store.del('vip_warn_time_day');
  store.del('vip_warn_char_level');
}

async function syncPendingDeduct(code) {
  try {
    const pending = store.getNum('vip_pending_deduct', 0);
    if (pending <= 0) return;
    const rem = await vipDeduct(code, pending);
    if (rem !== null) store.set('vip_pending_deduct', 0);
  } catch {}
}

// Page load: re-verify a saved code, else check the free piece.
async function checkAccessOnStart() {
  if (PLAIN) { accessChecked = true; applyAccessState(); return; }
  try {
    const savedCode = store.get('vip_code', '');
    let vipOk = false;
    let savedCodeDead = false;
    if (savedCode) {
      await syncPendingDeduct(savedCode);
      const r = await vipVerify(savedCode);
      if (r.ok) {
        vipOk = true;
        vipRemaining = r.remaining;
        vipExpiry = r.expiry;
        cacheVerifiedQuota(r.remaining, r.expiry);
      } else if (!r.reached) {
        const cachedRem = store.getNum('vip_remaining', 0);
        const cachedExp = store.getNum('vip_expiry', 0);
        if (cachedExp > Date.now() && cachedRem > 0) {
          vipOk = true;
          vipRemaining = cachedRem;
          vipExpiry = cachedExp;
        } else {
          clearVipCache();
          savedCodeDead = true;
        }
      } else {
        clearVipCache();
        savedCodeDead = true;
      }
    }
    if (vipOk) {
      vipActive = true;
      setVipLocked(false);
    } else {
      vipActive = false;
      if (savedCodeDead) setVipLocked(true);
      const free = await vipFreeStatus();
      if (free !== null) {
        freeAvailable = free;
        store.set('free_used', (!free).toString());
        if (!free) {
          store.set('free_pending_sync', 'false');
        } else if (store.getBool('free_pending_sync', false)) {
          if (await vipUseFree()) store.set('free_pending_sync', 'false');
        }
      } else {
        freeAvailable = !store.getBool('free_used', false);
      }
    }
  } catch {}
  accessChecked = true;
  applyAccessState();
  if (vipActive) maybeShowWarnings();
}

async function verifyCodeFromInput() {
  if (!els.vipCodeInput || !els.vipVerifyBtn) return;
  const code = els.vipCodeInput.value.trim();
  if (!code) {
    if (els.vipStatusText) els.vipStatusText.textContent = 'VIP Code ကို ရိုက်ထည့်ပါ။';
    return;
  }
  els.vipVerifyBtn.disabled = true;
  if (els.vipStatusText) els.vipStatusText.textContent = 'ခဏစောင့်ပါ…';
  const r = await vipVerify(code);
  els.vipVerifyBtn.disabled = false;
  if (r.ok) {
    cacheVerifiedQuota(r.remaining, r.expiry);
    store.set('vip_code', code);
    setVipLocked(false);
    vipActive = true;
    vipRemaining = r.remaining;
    vipExpiry = r.expiry;
    els.vipCodeInput.value = '';
    if (els.vipStatusText) els.vipStatusText.textContent = '';
    applyAccessState();
    maybeShowWarnings();
    toast('VIP ဖွင့်ပြီးပါပြီ။');
  } else if (!r.reached) {
    if (els.vipStatusText) els.vipStatusText.textContent = 'Server နဲ့ ချိတ်ဆက်လို့မရသေးပါ။ ခဏနေမှ ထပ်ကြိုးစားပါ။';
  } else {
    if (els.vipStatusText) {
      const err = (r.error || '').toLowerCase();
      if (err.includes('expir')) els.vipStatusText.textContent = 'VIP သက်တမ်း ကုန်သွားပါပြီ။';
      else els.vipStatusText.textContent = 'Code မမှန်ပါ။ ထပ်စစ်ပေးပါ။';
    }
  }
}

function deductForChunk(chars) {
  if (!vipActive || chars <= 0) return;
  vipRemaining = Math.max(0, vipRemaining - chars);
  store.set('vip_remaining', vipRemaining);
  const code = store.get('vip_code', '');
  if (!code) return;
  vipDeduct(code, chars).then((rem) => {
    if (rem === null) {
      const pending = store.getNum('vip_pending_deduct', 0) + chars;
      store.set('vip_pending_deduct', pending);
    }
  }).catch(() => {});
}

function markFreeUsed() {
  freeAvailable = false;
  store.set('free_used', 'true');
  vipUseFree().then((ok) => {
    if (!ok) store.set('free_pending_sync', 'true');
  }).catch(() => {});
  if (els.freeBadge) els.freeBadge.classList.add('hidden');
}

// Warnings are warning ONLY: a dismissible alert, no navigation to the VIP page.
function showWarnDialog(msg) {
  openModal({
    title: '',
    bodyHTML: `<p>${msg.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`,
    buttons: [{ label: 'ပိတ်မယ်', class: 'btn-blue', onClick: () => {} }],
  });
}

function maybeShowWarnings() {
  if (!vipActive) return;
  const days = daysRemaining(vipExpiry);
  if (days >= 1 && days <= 3) {
    const today = Math.floor(Date.now() / DAY_MS);
    if (store.getNum('vip_warn_time_day', -1) !== today) {
      store.set('vip_warn_time_day', today);
      showWarnDialog('VIP သက်တမ်း ' + days + ' ရက် ကျန်ပါသေးတယ်။');
      return; // one warning per page load is enough
    }
  }
  maybeShowCharWarning();
}

function charWarnThreshold(remaining) {
  if (remaining <= 5000) return 5000;
  if (remaining <= 10000) return 10000;
  if (remaining <= 15000) return 15000;
  return 0;
}

function maybeShowCharWarning() {
  if (!vipActive) return;
  const t = charWarnThreshold(vipRemaining);
  if (t === 0) return;
  if (store.getNum('vip_warn_char_level', 0) === t) return;
  store.set('vip_warn_char_level', t);
  showWarnDialog('VIP စာလုံး ' + vipRemaining + ' လုံး ကျန်ပါသေးတယ်။');
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
function updateCount() {
  if (els.countText) els.countText.textContent = els.textInput.value.length + ' / 5000 စာလုံး';
}

async function init() {
  paintSpeedPills();
  document.querySelectorAll('.speed-pill').forEach((b) => {
    b.addEventListener('click', () => selectSpeed(parseFloat(b.dataset.rate)));
  });
  if (els.textInput) {
    els.textInput.addEventListener('input', updateCount);
    updateCount();
  }
  if (els.genBtn) els.genBtn.addEventListener('click', startDirectGeneration);
  if (els.playBtn) els.playBtn.addEventListener('click', togglePlay);
  if (els.stopBtn) els.stopBtn.addEventListener('click', stopPlayback);
  if (els.saveBtn) els.saveBtn.addEventListener('click', async () => {
    let wav = lastWav;
    if (!wav && recents.length > 0) {
      try { wav = new Uint8Array(await recents[0].blob.arrayBuffer()); } catch {}
    }
    if (!wav) { setStatus('သိမ်းစရာ အသံ မရှိသေးပါ။'); return; }
    await saveWavDownload(wav);
  });
  if (els.addVoiceBtn) els.addVoiceBtn.addEventListener('click', () => els.voiceFileInput.click());
  if (els.voiceFileInput) els.voiceFileInput.addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    await handleVoiceFile(f);
  });
  if (els.recordVoiceBtn) els.recordVoiceBtn.addEventListener('click', startRecording);
  if (els.vipVerifyBtn) els.vipVerifyBtn.addEventListener('click', verifyCodeFromInput);

  // Quotes slideshow: a random quote right away, then a new one every 6s.
  lastQuoteIndex = Math.floor(Math.random() * QUOTES.length);
  if (els.quotesText) els.quotesText.textContent = '"' + QUOTES[lastQuoteIndex] + '"';
  setInterval(showNextQuote, 6000);

  await loadRecents();
  renderRecents();
  await loadVoices();
  await restoreSelectedVoice();
  renderVoices();
  restoreAudioControls();

  if (PLAIN) {
    applyAccessState();
  } else {
    checkAccessOnStart();
  }
}

init().catch((e) => {
  console.error(e);
  setStatus('ဖွင့်လို့မရခဲ့ပါ: ' + (e && e.message ? e.message : e));
});
