import {
  chunkSegmentsWithOverlap,
  normalizeText,
  parseCsvToStructuredText,
} from './chunker.util';

describe('chunker.util', () => {
  it('normalizes line endings and removes null bytes', () => {
    const input = 'Line one\r\nLine two\u0000\n\n\n\nLine three  \n';
    expect(normalizeText(input)).toBe('Line one\nLine two\n\nLine three');
  });

  it('formats CSV rows with header context including quoted commas', () => {
    const csv = 'Code,Title,Owner\nPOL-01,"Leave, Travel & Per Diem",HR\nPOL-02,"IT ""Zero Trust"" Policy",SecOps\n';
    const formatted = parseCsvToStructuredText(csv);
    expect(formatted).toContain('Code: POL-01 | Title: Leave, Travel & Per Diem | Owner: HR');
    expect(formatted).toContain('Code: POL-02 | Title: IT "Zero Trust" Policy | Owner: SecOps');
  });

  it('chunks long segments with overlap while preserving page numbers', () => {
    const sentence = 'Bluehouse Technologies standard operating procedures govern institutional AI usage. ';
    const longText = sentence.repeat(25); // ~2075 chars
    const chunks = chunkSegmentsWithOverlap(
      [
        { pageNumber: 1, text: longText },
        { pageNumber: 2, text: 'Page two short note.' },
      ],
      800,
      150,
    );

    expect(chunks.length).toBeGreaterThanOrEqual(4);
    expect(chunks[0].chunkIndex).toBe(0);
    expect(chunks[0].pageNumber).toBe(1);
    expect(chunks[0].content.length).toBeLessThanOrEqual(800);

    const lastChunk = chunks[chunks.length - 1];
    expect(lastChunk.pageNumber).toBe(2);
    expect(lastChunk.content).toBe('Page two short note.');

    // Verify overlap exists between chunk 0 and chunk 1
    const tailWords = chunks[0].content.slice(-60);
    expect(chunks[1].content).toContain(tailWords.trim().split(/\s+/).slice(-3).join(' '));
  });
});

