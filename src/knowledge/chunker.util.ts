import pdfParse from 'pdf-parse';

export interface TextChunk {
  chunkIndex: number;
  pageNumber: number | null;
  content: string;
}

export interface PageSegment {
  pageNumber: number | null;
  text: string;
}

export function normalizeText(raw: string): string {
  return raw
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function parseCsvRows(rawCsv: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < rawCsv.length; i++) {
    const char = rawCsv[i];
    const next = rawCsv[i + 1];

    if (inQuotes) {
      if (char === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentField += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (char === '\r' && next === '\n') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
      i++;
    } else if (char === '\n' || char === '\r') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
    } else {
      currentField += char;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((cell) => cell.length > 0)) {
      rows.push(currentRow);
    }
  }

  return rows;
}

export function parseCsvToStructuredText(rawCsv: string): string {
  const rows = parseCsvRows(rawCsv);
  if (rows.length === 0) {
    return '';
  }
  if (rows.length === 1) {
    return normalizeText(rows[0].join(' | '));
  }

  const headers = rows[0].map((h, idx) => h || `column_${idx + 1}`);
  const formattedLines = rows.slice(1).map((row) => {
    const pairs = headers.map((header, idx) => `${header}: ${row[idx] ?? ''}`);
    return pairs.join(' | ');
  });

  return normalizeText(formattedLines.join('\n'));
}

interface PdfTextItem {
  str?: string;
  transform?: number[];
}

interface PdfPageData {
  getTextContent: () => Promise<{ items: PdfTextItem[] }>;
}

export async function extractPdfPages(buffer: Buffer): Promise<PageSegment[]> {
  const pages: PageSegment[] = [];
  let pageCounter = 0;

  await pdfParse(buffer, {
    pagerender: async (pageData: PdfPageData) => {
      pageCounter += 1;
      const currentPage = pageCounter;
      const textContent = await pageData.getTextContent();

      let lastY: number | null = null;
      let pageText = '';

      for (const item of textContent.items) {
        const str = item.str ?? '';
        const y = Array.isArray(item.transform) ? item.transform[5] : undefined;

        if (lastY !== null && y !== undefined && Math.abs(lastY - y) > 2) {
          pageText += '\n';
        } else if (pageText.length > 0 && !pageText.endsWith(' ') && !pageText.endsWith('\n') && str) {
          pageText += ' ';
        }

        pageText += str;
        if (y !== undefined) {
          lastY = y;
        }
      }

      const normalized = normalizeText(pageText);
      if (normalized.length > 0) {
        pages.push({ pageNumber: currentPage, text: normalized });
      }
      return normalized;
    },
  });

  return pages;
}

function splitIntoUnits(text: string, maxChunkSize: number): string[] {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const units: string[] = [];

  for (const para of paragraphs) {
    if (para.length <= maxChunkSize) {
      units.push(para);
      continue;
    }

    const sentences = para
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const sentence of sentences) {
      if (sentence.length <= maxChunkSize) {
        units.push(sentence);
        continue;
      }

      // Hard-split oversized single sentences along word boundaries when possible.
      let remaining = sentence;
      while (remaining.length > maxChunkSize) {
        let cut = remaining.lastIndexOf(' ', maxChunkSize);
        if (cut < Math.floor(maxChunkSize * 0.4)) {
          cut = maxChunkSize;
        }
        units.push(remaining.slice(0, cut).trim());
        remaining = remaining.slice(cut).trim();
      }
      if (remaining.length > 0) {
        units.push(remaining);
      }
    }
  }

  return units;
}

function extractOverlapTail(text: string, overlapSize: number): string {
  if (overlapSize <= 0 || text.length === 0) {
    return '';
  }
  if (text.length <= overlapSize) {
    return text;
  }
  const sliceStart = text.length - overlapSize;
  const wordBoundary = text.indexOf(' ', sliceStart);
  if (wordBoundary !== -1 && text.length - wordBoundary >= Math.floor(overlapSize * 0.4)) {
    return text.slice(wordBoundary + 1).trim();
  }
  return text.slice(sliceStart).trim();
}

export function chunkSegmentsWithOverlap(
  segments: PageSegment[],
  chunkSize = 800,
  overlap = 150,
): TextChunk[] {
  const chunks: TextChunk[] = [];
  let chunkIndex = 0;

  for (const segment of segments) {
    const normalized = normalizeText(segment.text);
    if (!normalized) {
      continue;
    }

    const units = splitIntoUnits(normalized, chunkSize);
    let current = '';

    for (const unit of units) {
      const candidate = current ? `${current}\n\n${unit}` : unit;
      if (candidate.length <= chunkSize) {
        current = candidate;
        continue;
      }

      if (current) {
        chunks.push({
          chunkIndex,
          pageNumber: segment.pageNumber,
          content: current,
        });
        chunkIndex += 1;

        const overlapPrefix = extractOverlapTail(current, overlap);
        const withOverlap = overlapPrefix ? `${overlapPrefix}\n\n${unit}` : unit;
        current = withOverlap.length <= chunkSize ? withOverlap : unit;
      } else {
        current = unit;
      }
    }

    if (current) {
      chunks.push({
        chunkIndex,
        pageNumber: segment.pageNumber,
        content: current,
      });
      chunkIndex += 1;
    }
  }

  return chunks;
}

