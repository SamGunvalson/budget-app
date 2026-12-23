// Minimal RFC 822 / MIME reader for card-alert emails. Gmail's API returns the
// raw message (format=raw); this extracts headers and the first text/plain and
// text/html parts. It deliberately handles only what alert emails use:
// multipart nesting, quoted-printable, base64, and RFC 2047 encoded words.

function splitHeaderBlock(raw) {
  const match = /\r?\n\r?\n/.exec(raw);
  if (!match) return { head: raw, body: "" };
  return { head: raw.slice(0, match.index), body: raw.slice(match.index + match[0].length) };
}

/** Parse a header block into an ordered list of { name, value } (name lowercased). */
export function parseHeaders(head) {
  const headers = [];
  for (const line of head.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && headers.length) {
      headers[headers.length - 1].value += " " + line.trim();
    } else {
      const idx = line.indexOf(":");
      if (idx > 0) {
        headers.push({ name: line.slice(0, idx).trim().toLowerCase(), value: line.slice(idx + 1).trim() });
      }
    }
  }
  return headers;
}

/** All values of a header, top (most recently added) first. */
export function headerValues(headers, name) {
  const key = name.toLowerCase();
  return headers.filter((h) => h.name === key).map((h) => h.value);
}

export function headerValue(headers, name) {
  return headerValues(headers, name)[0] ?? null;
}

function headerParam(value, param) {
  if (!value) return null;
  const re = new RegExp(`(?:^|;)\\s*${param}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i");
  const m = re.exec(value);
  return m ? (m[1] ?? m[2]) : null;
}

function decodeBytes(bytes, charset) {
  const label = (charset || "utf-8").toLowerCase();
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export function decodeQuotedPrintableBytes(str) {
  const s = str.replace(/=\r?\n/g, "");
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    const hex = s.slice(i + 1, i + 3);
    if (s[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else {
      bytes.push(...Buffer.from(s[i], "utf8"));
    }
  }
  return Buffer.from(bytes);
}

function decodeTransfer(body, encoding, charset) {
  const enc = (encoding || "7bit").toLowerCase();
  if (enc === "quoted-printable") return decodeBytes(decodeQuotedPrintableBytes(body), charset);
  if (enc === "base64") return decodeBytes(Buffer.from(body.replace(/\s+/g, ""), "base64"), charset);
  return body;
}

/** Decode RFC 2047 encoded words, e.g. =?UTF-8?Q?You_made_a_purchase?= */
export function decodeEncodedWords(value) {
  if (!value) return value;
  return value
    .replace(/(\?=)\s+(=\?)/g, "$1$2")
    .replace(/=\?([^?]+)\?([QqBb])\?([^?]*)\?=/g, (_, charset, mode, text) => {
      const bytes =
        mode.toUpperCase() === "B"
          ? Buffer.from(text, "base64")
          : decodeQuotedPrintableBytes(text.replace(/_/g, " "));
      return decodeBytes(bytes, charset);
    });
}

function walk(raw, out, depth) {
  if (depth > 10) return;
  const { head, body } = splitHeaderBlock(raw);
  const headers = parseHeaders(head);
  const contentType = headerValue(headers, "content-type") || "text/plain";
  const mediaType = contentType.split(";")[0].trim().toLowerCase();

  if (mediaType.startsWith("multipart/")) {
    const boundary = headerParam(contentType, "boundary");
    if (!boundary) return;
    const delimiter = `--${boundary}`;
    const sections = body.split(delimiter).slice(1);
    for (const section of sections) {
      if (section.startsWith("--")) break;
      walk(section.replace(/^\r?\n/, ""), out, depth + 1);
    }
    return;
  }

  if (mediaType !== "text/plain" && mediaType !== "text/html") return;
  const key = mediaType === "text/plain" ? "text" : "html";
  if (out[key] != null) return;
  const disposition = headerValue(headers, "content-disposition") || "";
  if (/^attachment/i.test(disposition)) return;
  out[key] = decodeTransfer(
    body,
    headerValue(headers, "content-transfer-encoding"),
    headerParam(contentType, "charset"),
  );
}

/**
 * @param {string} raw full RFC 822 message
 * @returns {{ headers: {name:string,value:string}[], subject: string|null, from: string|null, text: string|null, html: string|null }}
 */
export function parseEmail(raw) {
  const { head } = splitHeaderBlock(raw);
  const headers = parseHeaders(head);
  const parts = { text: null, html: null };
  walk(raw, parts, 0);
  return {
    headers,
    subject: decodeEncodedWords(headerValue(headers, "subject")),
    from: decodeEncodedWords(headerValue(headers, "from")),
    text: parts.text,
    html: parts.html,
  };
}
