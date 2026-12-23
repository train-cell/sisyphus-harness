/**
 * What the model reads of a tool's output (plan 7.1 step 5): a short text, and where the rest is. The beginning says what
 * ran and the end says how it went, so both stay, and the middle goes.
 */
const HEAD_SHARE = 0.6;

export interface ShortOutput {
  readonly text: string;
  readonly cut: boolean;
}

export function shorten(output: string, maxBytes: number, handles: readonly string[]): ShortOutput {
  const bytes = Buffer.from(output, "utf8");
  if (bytes.length <= maxBytes) return { text: output, cut: false };
  const head = before(bytes, Math.floor(maxBytes * HEAD_SHARE));
  const tail = after(bytes, bytes.length - (maxBytes - Math.floor(maxBytes * HEAD_SHARE)));
  const left = bytes.length - Buffer.byteLength(head) - Buffer.byteLength(tail);
  const where = handles.length === 1 ? handles[0] : `${handles[0]} and ${handles.length - 1} more`;
  return {
    text: `${head}\n[${left} of ${bytes.length} bytes are left out here. All of it: ${where}]\n${tail}`,
    cut: true,
  };
}

/** Up to a byte, without half a letter, and up to a whole line when one ends close by. */
function before(bytes: Buffer, limit: number): string {
  let end = limit;
  while (end > 0 && isInside(bytes[end])) end -= 1;
  const line = bytes.lastIndexOf(0x0a, end - 1);
  return bytes.subarray(0, line > end * 0.8 ? line : end).toString("utf8");
}

function after(bytes: Buffer, from: number): string {
  let start = from;
  while (start < bytes.length && isInside(bytes[start])) start += 1;
  const line = bytes.indexOf(0x0a, start);
  const near = line !== -1 && line - start < (bytes.length - start) * 0.2;
  return bytes.subarray(near ? line + 1 : start).toString("utf8");
}

/** A byte that continues a letter of UTF-8. */
function isInside(byte: number | undefined): boolean {
  return byte !== undefined && (byte & 0xc0) === 0x80;
}
