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
 * Extracts text from a payment screenshot locally in the browser via Tesseract.js WASM.
 * Raw image never leaves the user's device.
 */
export async function extractImageLocal(
  file: File,
  onProgress?: (p: ExtractProgress) => void,
): Promise<{ text: string; engine: string }> {
  onProgress?.({ stage: 'Starting local OCR engine...', percent: 10 });
  const Tesseract = await import('tesseract.js');
  const res = await Tesseract.recognize(file, 'eng', {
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
