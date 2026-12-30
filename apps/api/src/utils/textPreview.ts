const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Keep the existing UTF-16 budget without splitting an emoji or combining sequence. */
export function textPreview(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const boundary = graphemes.segment(text).containing(limit);
  return text.slice(0, boundary?.index ?? limit);
}
