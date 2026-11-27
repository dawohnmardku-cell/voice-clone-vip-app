// timeStretch.js — pitch-preserving time-stretch (WSOLA), a faithful
// JavaScript port of the Android app's TimeStretch.java (segmented WSOLA
// with alignJoin cross-correlation alignment and fractional hop
// accumulation). Pure ES module: no dependencies, works in the browser
// and in Node (used by test-wsola.mjs).
//
// rate is the speed: 1.2 plays 20% faster (output ~0.833x as long),
// 0.8 plays 20% slower (output ~1.25x as long). Pitch is preserved.
// rate === 1.0 returns the input unchanged (bit-identical).
//
// The port mirrors the Java arithmetic on purpose: Float32Array for the
// overlap-add buffers (Java float), Math.trunc for Java (int)/(long)
// casts, and integer-exact correlation sums (products of 16-bit samples,
// far below 2^53, so JS doubles hold them exactly).

const WINDOW = 1024;    // ~21 ms at 48 kHz
const ANAL_HOP = 256;   // analysis hop
const MAX_SHIFT = 256;  // WSOLA search range (+/-) around nominal
const CORR_LEN = 512;   // samples used for alignment (~2 pitch periods)
const SEGMENT_SECONDS = 20;
const OVERLAP_MS = 500;
const ALIGN_SEARCH = 4000;
const ALIGN_WIN = 8192;
const LONG_MIN = -9223372036854775808; // Java Long.MIN_VALUE (exact as a double)

// ---------------------------------------------------------------------------
// WAV helpers (PCM, mono, 16-bit — the format the app produces and uses)
// ---------------------------------------------------------------------------

export function parseWavHeader(wav) {
  if (!wav || wav.length < 44) throw new Error('WAV too short');
  const tag = (o, t) => {
    for (let i = 0; i < t.length; i++) if (wav[o + i] !== t.charCodeAt(i)) return false;
    return true;
  };
  if (!tag(0, 'RIFF') || !tag(8, 'WAVE')) throw new Error('Not a WAV file');
  const u32 = (o) => (wav[o] | (wav[o + 1] << 8) | (wav[o + 2] << 16) | (wav[o + 3] << 24)) >>> 0;
  const u16 = (o) => wav[o] | (wav[o + 1] << 8);
  let pos = 12;
  let fmt = -1, channels = -1, sampleRate = -1, bits = -1;
  let dataOff = -1, dataLen = -1;
  while (pos + 8 <= wav.length) {
    const id = String.fromCharCode(wav[pos], wav[pos + 1], wav[pos + 2], wav[pos + 3]);
    const size = u32(pos + 4);
    if (id === 'fmt ') {
      fmt = u16(pos + 8);
      channels = u16(pos + 10);
      sampleRate = u32(pos + 12);
      bits = u16(pos + 22);
    } else if (id === 'data') {
      dataOff = pos + 8;
      dataLen = size;
      break;
    }
    pos += 8 + size + (size & 1);
  }
  if (fmt !== 1) throw new Error('WAV is not PCM');
  if (channels !== 1) throw new Error('WAV is not mono');
  if (bits !== 16) throw new Error('WAV is not 16-bit');
  if (dataOff < 0 || dataOff + dataLen > wav.length) throw new Error('WAV data chunk missing');
  return { sampleRate, dataOff, dataLen };
}

export function readWavSamples(wav) {
  const info = parseWavHeader(wav);
  const n = info.dataLen / 2;
  const s = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const b = info.dataOff + i * 2;
    s[i] = (wav[b] | (wav[b + 1] << 8)) << 16 >> 16;
  }
  return { samples: s, sampleRate: info.sampleRate };
}

export function encodeWav(pcm, sampleRate) {
  const dataLen = pcm.length * 2;
  const out = new Uint8Array(44 + dataLen);
  const dv = new DataView(out.buffer);
  const wstr = (o, s) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  wstr(0, 'RIFF');
  dv.setUint32(4, 36 + dataLen, true);
  wstr(8, 'WAVE');
  wstr(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);   // PCM
  dv.setUint16(22, 1, true);   // mono
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true);   // block align
  dv.setUint16(34, 16, true);  // bits
  wstr(36, 'data');
  dv.setUint32(40, dataLen, true);
  for (let i = 0; i < pcm.length; i++) dv.setInt16(44 + i * 2, pcm[i], true);
  return out;
}

// ---------------------------------------------------------------------------
// Single-segment WSOLA (mirrors TimeStretch.stretch)
// ---------------------------------------------------------------------------

function addWindowed(out, wsum, inp, a, s, win) {
  for (let j = 0; j < win.length; j++) {
    out[s + j] += inp[a + j] * win[j];
    wsum[s + j] += win[j];
  }
}

export function stretchPcm(inp, rate) {
  if (!inp) return null;
  if (rate === 1.0 || inp.length < WINDOW * 2) return inp;

  const win = new Float32Array(WINDOW);
  for (let i = 0; i < WINDOW; i++) {
    win[i] = 0.5 - 0.5 * Math.cos((2.0 * Math.PI * i) / (WINDOW - 1));
  }

  const estOut = Math.trunc(inp.length / rate) + WINDOW + 1024;
  const out = new Float32Array(estOut);
  const wsum = new Float32Array(estOut);

  const nCand = 2 * MAX_SHIFT + 1;
  const corr = new Float64Array(nCand); // holds long values (exact in double)
  const coarseStep = 4;
  const nCoarse = Math.trunc((nCand + coarseStep - 1) / coarseStep);
  const coarse = new Float64Array(nCoarse);
  const outWin = new Int32Array(CORR_LEN);

  addWindowed(out, wsum, inp, 0, 0, win);
  let lastSynth = 0;
  let k = 1;
  const synthStep = ANAL_HOP / rate;
  let synthPos = 0.0;
  let prevS = 0;
  let prevDelta = 0;
  for (;;) {
    synthPos += synthStep;
    const s = Math.round(synthPos);
    const aExp = k * ANAL_HOP;
    if (aExp + WINDOW > inp.length) break;
    if (s + WINDOW > estOut) break;

    const driftPerFrame = ANAL_HOP - (s - prevS);
    const dExp = prevDelta - driftPerFrame;
    let bestDelta = prevDelta; // in silence keep the delta: no drift
    let outEnergy = 0;
    for (let j = 0; j < CORR_LEN; j++) {
      const v = Math.trunc(out[s + j]);
      outWin[j] = v;
      outEnergy += v * v;
    }
    // Skip the search in near-silence: misalignment there is inaudible.
    if (outEnergy > 1000 * CORR_LEN) {
      coarse.fill(LONG_MIN);
      let coarseBest = LONG_MIN;
      for (let ci = 0; ci < nCoarse; ci++) {
        const d = ci * coarseStep - MAX_SHIFT;
        const a = aExp + d;
        if (a < 0 || a + WINDOW > inp.length) continue;
        let c = 0;
        for (let j = 0; j < CORR_LEN; j += coarseStep) c += outWin[j] * inp[a + j];
        coarse[ci] = c;
        if (c > coarseBest) coarseBest = c;
      }
      corr.fill(LONG_MIN);
      // 10% below the coarse best (sign-safe).
      const refineThresh = coarseBest - Math.trunc(0.10 * Math.abs(coarseBest));
      for (let ci = 0; ci < nCoarse; ci++) {
        if (coarse[ci] < refineThresh) continue;
        const dc = ci * coarseStep - MAX_SHIFT;
        for (let d = dc - 3; d <= dc + 3; d++) {
          const di = d + MAX_SHIFT;
          if (di < 0 || di >= nCand || corr[di] !== LONG_MIN) continue;
          const a = aExp + d;
          if (a < 0 || a + WINDOW > inp.length) continue;
          let c = 0;
          for (let j = 0; j < CORR_LEN; j++) c += outWin[j] * inp[a + j];
          corr[di] = c;
        }
      }
      let best = LONG_MIN;
      for (let di = 0; di < nCand; di++) if (corr[di] > best) best = corr[di];
      // Among near-best alignments, prefer the one closest to dExp.
      const thresh = Math.trunc(best * 0.98);
      let pick = 0;
      let pickDist = 2147483647;
      for (let di = 0; di < nCand; di++) {
        if (corr[di] < thresh) continue;
        const d = di - MAX_SHIFT;
        const dist = Math.abs(d - dExp);
        if (dist < pickDist) { pickDist = dist; pick = d; }
      }
      bestDelta = pick;
    }
    // Safety clamp: the chosen window must lie inside the input.
    if (aExp + bestDelta + WINDOW > inp.length) bestDelta = inp.length - WINDOW - aExp;
    if (aExp + bestDelta < 0) bestDelta = -aExp;
    prevDelta = bestDelta;
    prevS = s;
    addWindowed(out, wsum, inp, aExp + bestDelta, s, win);
    lastSynth = s;
    k++;
  }

  const outLen = Math.min(lastSynth + WINDOW, estOut);
  const res = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const w = wsum[i];
    let v = w > 1e-6 ? out[i] / w : 0;
    if (v > 32767) v = 32767;
    else if (v < -32768) v = -32768;
    res[i] = Math.round(v);
  }
  return res;
}

// ---------------------------------------------------------------------------
// Segment join alignment (mirrors TimeStretch.alignJoin)
// ---------------------------------------------------------------------------

function alignJoin(tail, head) {
  const n = Math.min(tail.length, head.length);
  if (n < 1024) return 0;
  const win = Math.min(ALIGN_WIN, n);
  const base = Math.trunc((n - win) / 2);
  let eTail = 0;
  for (let i = 0; i < win; i++) { const v = tail[base + i]; eTail += v * v; }
  if (eTail <= 0) return 0;
  let bestD = 0;
  let bestC = -2;
  const eTailD = eTail;
  if (base >= ALIGN_SEARCH && base + win + ALIGN_SEARCH <= head.length) {
    // Fast path: the window stays inside head for every lag.
    let eHead = 0;
    const hStart = base - ALIGN_SEARCH;
    for (let i = 0; i < win; i++) { const v = head[hStart + i]; eHead += v * v; }
    for (let d = -ALIGN_SEARCH; d <= ALIGN_SEARCH; d++) {
      const h0 = base + d;
      if (eHead > 0) {
        let cross = 0;
        for (let i = 0; i < win; i++) cross += tail[base + i] * head[h0 + i];
        const c = cross / Math.sqrt(eTailD * eHead);
        if (c > bestC) { bestC = c; bestD = d; }
      }
      if (d < ALIGN_SEARCH) {
        const vOut = head[h0];
        const vIn = head[h0 + win];
        eHead += vIn * vIn - vOut * vOut;
      }
    }
  } else {
    // General path: window may run off the ends of head (tiny final segment).
    for (let d = -ALIGN_SEARCH; d <= ALIGN_SEARCH; d++) {
      let eHead = 0, cross = 0, cnt = 0;
      for (let i = 0; i < win; i++) {
        const hi = base + i + d;
        if (hi < 0 || hi >= head.length) continue;
        const hv = head[hi];
        cross += tail[base + i] * hv;
        eHead += hv * hv;
        cnt++;
      }
      if (cnt < win / 2 || eHead <= 0) continue;
      const c = cross / Math.sqrt(eTailD * eHead);
      if (c > bestC) { bestC = c; bestD = d; }
    }
  }
  return bestD;
}

// ---------------------------------------------------------------------------
// Segmented stretch of a whole WAV (mirrors TimeStretch.stretchWavPcm /
// stretchWav). writer(pcmInt16Array) receives stretched samples in order.
// Returns { samples, sampleRate }.
// ---------------------------------------------------------------------------

export function stretchWavPcm(wav, rate, writer) {
  const info = parseWavHeader(wav);
  const sr = info.sampleRate;
  const total = info.dataLen / 2;
  const readSamples = (start, end) => {
    const n = end - start;
    const s = new Int16Array(n);
    const base = info.dataOff + start * 2;
    for (let i = 0; i < n; i++) {
      s[i] = (wav[base + i * 2] | (wav[base + i * 2 + 1] << 8)) << 16 >> 16;
    }
    return s;
  };

  if (rate === 1.0) {
    const chunk = SEGMENT_SECONDS * sr;
    let pos = 0;
    while (pos < total) {
      const end = Math.min(pos + chunk, total);
      writer(readSamples(pos, end));
      pos = end;
    }
    return { samples: total, sampleRate: sr };
  }

  const segLen = SEGMENT_SECONDS * sr;
  const ovLen = Math.trunc((sr * OVERLAP_MS) / 1000);
  let outSamples = 0;
  let prevTail = null;
  let pos = 0;
  while (pos < total) {
    const segStart = pos;
    const segEnd = Math.min(pos + segLen + ovLen, total);
    const last = segEnd >= total;
    const out = stretchPcm(readSamples(segStart, segEnd), rate);
    let outPos = 0; // index into out where unwritten content starts
    if (prevTail !== null && prevTail.length > 0 && out.length > 0) {
      const d = alignJoin(prevTail, out);
      const mixedLen = Math.min(prevTail.length, out.length);
      const mixed = new Int16Array(mixedLen);
      for (let i = 0; i < mixedLen; i++) {
        const t = mixedLen <= 1 ? 1 : i / (mixedLen - 1);
        let oi = i + d;
        if (oi < 0) oi = 0;
        else if (oi >= out.length) oi = out.length - 1;
        mixed[i] = Math.round(prevTail[i] * (1 - t) + out[oi] * t);
      }
      writer(mixed);
      outSamples += mixedLen;
      outPos = mixedLen + d;
      if (outPos < 0) outPos = 0;
      if (outPos > out.length) outPos = out.length;
    }
    if (last) {
      if (out.length > outPos) {
        writer(out.subarray(outPos));
        outSamples += out.length - outPos;
      }
    } else {
      const nextStart = segStart + segLen;
      const overlapInput = Math.min(ovLen, total - nextStart);
      const fadeAfter = Math.max(1, Math.round(overlapInput / rate));
      const remaining = out.length - outPos;
      const tailLen = Math.min(fadeAfter, remaining);
      const bodyLen = remaining - tailLen;
      if (bodyLen > 0) {
        writer(out.subarray(outPos, outPos + bodyLen));
        outSamples += bodyLen;
      }
      prevTail = out.slice(out.length - tailLen);
    }
    pos = last ? total : segStart + segLen;
  }
  return { samples: outSamples, sampleRate: sr };
}

/** Stretch a mono PCM16 WAV; rate 1.0 returns the input bytes unchanged. */
export function stretchWav(wav, rate) {
  if (rate === 1.0) return wav;
  const chunks = [];
  const r = stretchWavPcm(wav, rate, (pcm) => chunks.push(pcm));
  let total = 0;
  for (const c of chunks) total += c.length;
  const pcm = new Int16Array(total);
  let off = 0;
  for (const c of chunks) { pcm.set(c, off); off += c.length; }
  return encodeWav(pcm, r.sampleRate);
}
