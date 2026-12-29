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

export interface OcrWordBox {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface OcrBlockLike {
  paragraphs?: {
    lines?: {
      words?: OcrWordBox[];
    }[];
  }[];
}

/**
 * Reconstructs clean horizontal table rows strictly from OCR word bounding boxes
 * when Tesseract fragments a wide table into multiple vertical column blocks.
 */
export function reconstructVisualRowsFromBlocks(
  blocks: OcrBlockLike[] | null | undefined,
): string | null {
  if (!blocks || blocks.length === 0) return null;

  const words: { text: string; x0: number; y0: number; x1: number; y1: number; yCenter: number; h: number }[] = [];
  for (const block of blocks) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        for (const w of line.words ?? []) {
          const text = (w.text ?? '').trim();
          if (!text || !w.bbox) continue;
          const { x0, y0, x1, y1 } = w.bbox;
          const h = Math.max(1, y1 - y0);
          words.push({
            text,
            x0,
            y0,
            x1,
            y1,
            yCenter: (y0 + y1) / 2,
            h,
          });
        }
      }
    }
  }

  if (words.length < 4) return null;

  const sortedHeights = words.map((w) => w.h).sort((a, b) => a - b);
  const medianH = Math.max(8, sortedHeights[Math.floor(sortedHeights.length / 2)]);
  const rowTol = medianH * 0.65;

  words.sort((a, b) => a.yCenter - b.yCenter || a.x0 - b.x0);

  const rows: { meanY: number; items: typeof words }[] = [];
  for (const w of words) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(w.yCenter - last.meanY) <= rowTol) {
      last.items.push(w);
      last.meanY = (last.meanY * (last.items.length - 1) + w.yCenter) / last.items.length;
    } else {
      rows.push({ meanY: w.yCenter, items: [w] });
    }
  }

  const lines: string[] = [];
  for (const row of rows) {
    row.items.sort((a, b) => a.x0 - b.x0);
    let out = row.items[0].text;
    for (let i = 1; i < row.items.length; i++) {
      const gap = row.items[i].x0 - row.items[i - 1].x1;
      out += gap > medianH * 0.9 ? '  ' : ' ';
      out += row.items[i].text;
    }
    lines.push(out);
  }

  return lines.join('\n');
}

/**
 * Upscales compact/wide table screenshots (~2x-3x) on an offscreen canvas with white background
 * and gentle 1%-clipped grayscale contrast normalization so small table fonts & decimal points
 * read crisply in local Tesseract.js. Tall phone payment screenshots pass through untouched.
 */
async function preprocessImageForOcr(
  file: File,
): Promise<{ input: File | Blob; isTableLike: boolean }> {
  if (typeof document === 'undefined') return { input: file, isTableLike: false };
  let source: CanvasImageSource | null = null;
  let width = 0;
  let height = 0;
  let cleanup: (() => void) | null = null;
  let canvas: HTMLCanvasElement | null = null;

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

    if (!source || width < 40 || height < 40) return { input: file, isTableLike: false };

    const maxDim = Math.max(width, height);
    const minDim = Math.min(width, height);
    // Keep tall phone payment screenshots (GPay/PhonePe/Apple Pay) untouched & fast
    const isTallPhoneScreenshot = height > width * 1.35;
    if (isTallPhoneScreenshot) return { input: file, isTableLike: false };

    const isTableLike = true;
    if (maxDim >= 2800 && minDim >= 1200) return { input: file, isTableLike };

    let scale = Math.min(3, Math.max(2, Math.floor(3800 / maxDim)));
    scale = Math.min(scale, 4096 / maxDim);
    if (scale < 1.3) return { input: file, isTableLike };

    const targetW = Math.round(width * scale);
    const targetH = Math.round(height * scale);
    canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { input: file, isTableLike };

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
      canvas!.toBlob((b) => resolve(b), 'image/png'),
    );
    return { input: blob ?? file, isTableLike };
  } catch {
    return { input: file, isTableLike: false };
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    cleanup?.();
  }
}

/**
 * Extracts text from a payment or portfolio table screenshot locally in the browser
 * via Tesseract.js WASM. Wide/table screenshots use single-block layout mode (PSM 6)
 * with word-bbox visual row reconstruction as a safety net so columns never split.
 */
export async function extractImageLocal(
  file: File,
  onProgress?: (p: ExtractProgress) => void,
): Promise<{ text: string; engine: string }> {
  onProgress?.({ stage: 'Starting local OCR engine...', percent: 10 });
  const { input: ocrInput, isTableLike } = await preprocessImageForOcr(file);
  const Tesseract = await import('tesseract.js');
  const worker = await Tesseract.createWorker('eng', 1, {
    logger: (m) => {
      if (m.status === 'recognizing text' && typeof m.progress === 'number') {
        onProgress?.({
          stage: `Reading screenshot locally (${Math.round(m.progress * 100)}%)...`,
          percent: Math.round(20 + m.progress * 75),
        });
      }
    },
  });
  try {
    if (isTableLike) {
      await worker.setParameters({
        tessedit_pageseg_mode: Tesseract.PSM.SINGLE_BLOCK,
        preserve_interword_spaces: '1',
      });
    }
    const res = await worker.recognize(ocrInput, {}, { blocks: true, text: true });
    let text = res.data.text || '';
    // Safety net: if Tesseract ever fragmented a layout into >1 block on a table-like image,
    // stitch visual rows back together strictly by (Y, X) word bounding boxes.
    if (isTableLike && (res.data.blocks?.length ?? 0) > 1) {
      const stitched = reconstructVisualRowsFromBlocks(res.data.blocks);
      if (stitched && stitched.trim().length > 10) {
        text = stitched;
      }
    }
    return {
      text,
      engine: 'local:tesseract.js',
    };
  } finally {
    try {
      await worker.terminate();
    } catch {
      // ignore termination errors
    }
  }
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
