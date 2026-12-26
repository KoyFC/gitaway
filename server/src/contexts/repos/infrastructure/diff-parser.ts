export type ParsedDiff = {
  binary: boolean;
  patch: string;
  truncated: boolean;
}

export const MAX_PATCH_BYTES = 64 * 1024;
export const MAX_LINE_CHARS = 1000;

// Takes the output of "git diff" for one file, without the headers before the
// first "@@", and cuts what the 3DS can't handle. It only cuts whole lines from
// the end, or the end of a long line, so it never breaks a character.
export function parseDiff(output: Buffer, outputTruncated: boolean): ParsedDiff {
  const lines = output.toString("utf8").split("\n");
  const last = lines.pop() ?? "";
  // Complete outputs end in "\n". If it was cut, a half line is only useful if it's a long one.
  if (outputTruncated && last.length > MAX_LINE_CHARS) {
    lines.push(last);
  }

  const start = lines.findIndex((line) => line.startsWith("@@ "));
  if (start === -1) {
    const binary = lines.some((line) => line.startsWith("Binary files "));
    return { binary, patch: "", truncated: outputTruncated };
  }

  let patch = "";
  let bytes = 0;
  let truncated = outputTruncated;
  for (const line of lines.slice(start)) {
    const shortLine = cutLine(line);
    truncated ||= shortLine !== line;

    bytes += Buffer.byteLength(shortLine) + 1;
    if (bytes > MAX_PATCH_BYTES) {
      truncated = true;
      break;
    }
    patch += `${shortLine}\n`;
  }

  return { binary: false, patch, truncated };
}

function cutLine(line: string): string {
  if (line.length <= MAX_LINE_CHARS) {
    return line;
  }
  // Emojis and other rare characters take two positions: don't keep only the first
  const code = line.charCodeAt(MAX_LINE_CHARS - 1);
  const isHalfCharacter = code >= 0xd800 && code <= 0xdbff;

  return line.slice(0, isHalfCharacter ? MAX_LINE_CHARS - 1 : MAX_LINE_CHARS);
}
