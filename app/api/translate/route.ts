/**
 * POST /api/translate — server-side proxy for Google Translate's public web
 * endpoint (no API key required). Keeping the request on the server avoids
 * browser CORS issues and keeps the third-party URL in one place.
 *
 * Request:  { text: string, target: string }   (target is a BCP-47-ish code)
 * Response: { translated: string, detectedSource: string, target: string }
 */

import { NextResponse } from "next/server";

export const runtime = "nodejs";

const MAX_CHARS = 4000;
const MAX_BODY_BYTES = 64 * 1024;
const CACHE_LIMIT = 300;
const cache = new Map<string, { translated: string; detectedSource: string; target: string }>();

/** Read the request body without buffering more than MAX_BODY_BYTES. */
async function readBody(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export async function POST(req: Request) {
  let raw: string | null;
  try {
    raw = await readBody(req);
  } catch {
    raw = null;
  }
  if (raw === null) {
    return NextResponse.json({ error: "request body too large" }, { status: 413 });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  if (!parsed || typeof parsed !== "object") {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  const body = parsed as { text?: unknown; target?: unknown };

  const text = typeof body.text === "string" ? body.text.trim().slice(0, MAX_CHARS) : "";
  if (!text) return NextResponse.json({ error: "text is required" }, { status: 400 });
  const target =
    typeof body.target === "string" && /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i.test(body.target)
      ? body.target
      : "en";

  const cacheKey = target + "\n" + text;
  const cached = cache.get(cacheKey);
  if (cached) return NextResponse.json(cached);

  const params = new URLSearchParams({ client: "gtx", sl: "auto", tl: target, dt: "t", q: text });
  try {
    const res = await fetch("https://translate.googleapis.com/translate_a/single?" + params, {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error("Google Translate returned HTTP " + res.status);
    const data: unknown = await res.json();
    const rows = Array.isArray(data) ? data : [];
    const segments = Array.isArray(rows[0]) ? (rows[0] as unknown[]) : [];
    const translated = segments
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === "string" ? seg[0] : ""))
      .join("");
    const detectedSource = typeof rows[2] === "string" ? rows[2] : "";
    const out = { translated, detectedSource, target };
    if (cache.size >= CACHE_LIMIT) cache.clear();
    cache.set(cacheKey, out);
    return NextResponse.json(out);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Translation failed" },
      { status: 502 },
    );
  }
}
