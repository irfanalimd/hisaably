import { api } from '../api';
import type { ServerOcrCapabilities } from '../types';

export interface ExtractProgress {
  stage: string;
  percent: number;
}

/**
 * Extracts text from a PDF locally in the browser using PDF.js,
 * reconstructing visual rows by Y-coordinate so tabular bank & investment statements stay aligned.
 */
export async function extractPdfLocal(
  file: File,
  onProgress?: (p: ExtractProgress) => void,
): Promise<{ text: string; engine: string }> {
  onProgress?.({ stage: 'Loading PDF engine locally...', percent: 15 });

  const pdfjs = await import('pdfjs-dist');
  // Point worker to bundled worker URL via Vite asset resolution
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url,
    ).toString();
  }

  const buf = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buf) });
  const doc = await loadingTask.promise;

  const pageLines: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    onProgress?.({
      stage: `Reading page ${p} of ${doc.numPages} locally...`,
      percent: Math.round(20 + (p / doc.numPages) * 70),
    });

    const page = await doc.getPage(p);
    const content = await page.getTextContent();

    // Group items into visual rows by rounded Y coordinate
    const rows = new Map<number, { x: number; str: string }[]>();
    for (const rawItem of content.items) {
      if (!('str' in rawItem) || !rawItem.str.trim()) continue;
      const x = rawItem.transform[4] ?? 0;
      const y = Math.round((rawItem.transform[5] ?? 0) / 3) * 3;
      const row = rows.get(y) ?? [];
      row.push({ x, str: rawItem.str });
      rows.set(y, row);
    }

    const sortedYs = Array.from(rows.keys()).sort((a, b) => b - a);
    for (const y of sortedYs) {
      const items = rows.get(y)!.sort((a, b) => a.x - b.x);
      pageLines.push(items.map((it) => it.str.trim()).join('  '));
    }
  }

  onProgress?.({ stage: 'Parsing extracted statement...', percent: 95 });
  return {
    text: pageLines.join('\n'),
    engine: 'local:pdf.js',
  };
}

/**
 * Upscales compact/wide table screenshots (~2x-3x) on an offscreen canvas with white background
 * and gentle 1%-clipped grayscale contrast normalization so small table fonts & decimal points
 * read crisply in local Tesseract.js. Tall phone payment screenshots pass through untouched.
 */
async function preprocessImageForOcr(file: File): Promise<File | Blob> {
  if (typeof document === 'undefined') return file;
  let source: CanvasImageSource | null = null;
  let width = 0;
  let height = 0;
  let cleanup: (() => void) | null = null;

  try {
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(file);
      source = bitmap;
      width = bitmap.width;
      height = bitmap.height;
      cleanup = () => bitmap.close?.();
    } else {
      const url = URL.createObjectURL(file);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('image load failed'));
          el.src = url;
        });
        source = img;
        width = img.naturalWidth || img.width;
        height = img.naturalHeight || img.height;
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    if (!source || width < 40 || height < 40) return file;

    const maxDim = Math.max(width, height);
    const minDim = Math.min(width, height);
    // Keep tall phone payment screenshots (GPay/PhonePe/Apple Pay) untouched & fast
    if (height > width * 1.35 && maxDim >= 1800) return file;

    if (maxDim >= 2800 && minDim >= 1200) return file;

    let scale = Math.min(3, Math.max(2, Math.floor(3800 / maxDim)));
    scale = Math.min(scale, 4096 / maxDim);
    if (scale < 1.3) return file;

    const targetW = Math.round(width * scale);
    const targetH = Math.round(height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;

    // White background prevents transparent dark PNG artifacts
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, targetW, targetH);

    // Grayscale luminance + gentle 1%-clipped autocontrast stretch
    const imgData = ctx.getImageData(0, 0, targetW, targetH);
    const data = imgData.data;
    const pixelCount = targetW * targetH;
    const hist = new Uint32Array(256);

    for (let i = 0; i < data.length; i += 4) {
      const lum = Math.min(255, Math.max(0, Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2])));
      data[i] = lum;
      hist[lum]++;
    }

    const clip = Math.floor(pixelCount * 0.01);
    let minL = 0;
    let acc = 0;
    while (minL < 255) {
      acc += hist[minL];
      if (acc > clip) break;
      minL++;
    }
    let maxL = 255;
    acc = 0;
    while (maxL > 0) {
      acc += hist[maxL];
      if (acc > clip) break;
      maxL--;
    }

    const stretch = maxL - minL >= 16;
    const span = stretch ? maxL - minL : 1;
    for (let i = 0; i < data.length; i += 4) {
      const l = data[i];
      const out = stretch
        ? Math.min(255, Math.max(0, Math.round(((l - minL) / span) * 255)))
        : l;
      data[i] = out;
      data[i + 1] = out;
      data[i + 2] = out;
      data[i + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png'),
    );
    return blob ?? file;
  } catch {
    return file;
  } finally {
    cleanup?.();
  }
}

/**
 * Extracts text from a payment screenshot locally in the browser via Tesseract.js WASM.
 * Raw image never leaves the user's device.
 */
export async function extractImageLocal(
  file: File,
  onProgress?: (p: ExtractProgress) => void,
): Promise<{ text: string; engine: string }> {
  onProgress?.({ stage: 'Starting local OCR engine...', percent: 10 });
  const ocrInput = await preprocessImageForOcr(file);
  const Tesseract = await import('tesseract.js');
  const res = await Tesseract.recognize(ocrInput, 'eng', {
    logger: (m) => {
      if (m.status === 'recognizing text' && typeof m.progress === 'number') {
        onProgress?.({
          stage: `Reading screenshot locally (${Math.round(m.progress * 100)}%)...`,
          percent: Math.round(20 + m.progress * 75),
        });
      }
    },
  });
  return {
    text: res.data.text || '',
    engine: 'local:tesseract.js',
  };
}

/**
 * Smart extractor: runs 100% locally by default; optionally uses the ephemeral server fallback
 * when handling large batches or when explicitly requested and server binaries are installed.
 */
export async function extractFileText(
  file: File,
  opts: {
    serverOcr: ServerOcrCapabilities;
    preferServerFallback: boolean;
    forceServer?: boolean;
    onProgress?: (p: ExtractProgress) => void;
  },
): Promise<{ text: string; engine: string }> {
  const isCsv =
    file.type === 'text/csv' ||
    file.type === 'application/vnd.ms-excel' ||
    file.name.toLowerCase().endsWith('.csv');

  if (isCsv) {
    opts.onProgress?.({ stage: 'Reading CSV locally...', percent: 60 });
    const text = await file.text();
    opts.onProgress?.({ stage: 'Parsing CSV transactions...', percent: 95 });
    return { text, engine: 'local:csv' };
  }

  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  const isLarge = file.size > 4 * 1024 * 1024; // > 4MB heavy batch threshold

  const canUseServer = isPdf ? opts.serverOcr.pdf : opts.serverOcr.image;
  const shouldUseServer = canUseServer && (opts.forceServer || (opts.preferServerFallback && isLarge));

  if (shouldUseServer) {
    opts.onProgress?.({ stage: 'Using ephemeral server fallback for heavy file...', percent: 45 });
    try {
      const res = await api.serverExtract(file);
      if (res.text && res.text.trim().length > 10) {
        return res;
      }
    } catch {
      // Gracefully fall back to 100% local extraction
    }
  }

  if (isPdf) {
    const local = await extractPdfLocal(file, opts.onProgress);
    // If PDF was scanned with no embedded text layer, try server fallback or warn cleanly
    if (local.text.trim().length < 20 && opts.serverOcr.pdf) {
      try {
        return await api.serverExtract(file);
      } catch {
        return local;
      }
    }
    return local;
  }

  return extractImageLocal(file, opts.onProgress);
}
