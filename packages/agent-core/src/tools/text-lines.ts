import { isUtf8 } from "node:buffer";
import { createReadStream } from "node:fs";

/** Bound memory even for a file that consists of a single unterminated line. */
export const MAX_TEXT_BYTES = 256 * 1024;

export async function* readTextLines(path: string, signal: AbortSignal): AsyncGenerator<string> {
  const stream = createReadStream(path, { signal });
  let parts: Buffer[] = [];
  let length = 0;
  function append(part: Buffer): void {
    length += part.length;
    if (length > MAX_TEXT_BYTES) throw new Error("A line exceeds the text tool's 256 KiB limit.");
    if (part.length > 0) parts.push(part);
  }
  function finish(): string {
    const bytes = parts.length === 1 ? parts[0]! : Buffer.concat(parts, length);
    if (bytes.includes(0) || !isUtf8(bytes)) throw new Error("This file is not UTF-8 text.");
    parts = [];
    length = 0;
    return bytes.toString("utf8");
  }
  try {
    for await (const chunk of stream) {
      const bytes = chunk as Buffer;
      let start = 0;
      for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, start)) {
        append(bytes.subarray(start, end));
        yield finish();
        start = end + 1;
      }
      append(bytes.subarray(start));
    }
    yield finish();
  } finally {
    stream.destroy();
  }
}
