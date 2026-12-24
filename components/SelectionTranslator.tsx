"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

type TextSelection = { text: string; rect: DOMRect };
type TranslationResult = { status: "loading" | "done" | "error"; text?: string; from?: string };
type TranslationResponse = { translated?: string; detectedSource?: string; error?: string };

const MAX_CHARS = 3500;

/** Target language follows the browser/OS language (e.g. zh-CN, en, ja). */
function browserLanguage(): string {
  const raw = (navigator.languages?.[0] || navigator.language || "en").toLowerCase();
  if (raw.startsWith("zh")) {
    return raw.includes("tw") || raw.includes("hk") || raw.includes("hant") ? "zh-TW" : "zh-CN";
  }
  return raw.split("-")[0] || "en";
}

function languageName(code: string, inLanguage: string): string {
  try {
    return new Intl.DisplayNames([inLanguage], { type: "language" }).of(code) || code;
  } catch {
    return code.toUpperCase();
  }
}

function sameLanguage(a: string, b: string): boolean {
  const normalize = (lang: string) => {
    const l = lang.toLowerCase();
    if (l.startsWith("zh")) return l.includes("tw") || l.includes("hant") ? "zh-tw" : "zh-cn";
    return l.split("-")[0];
  };
  return normalize(a) === normalize(b);
}

function isInTextLayer(node: Node): boolean {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return !!el?.closest(".pdf-text-layer");
}

function insidePopup(target: EventTarget | Node | null): boolean {
  if (!(target instanceof Node)) return false;
  const el = target.nodeType === Node.ELEMENT_NODE ? (target as Element) : target.parentElement;
  return !!el?.closest("[data-selection-translator]");
}

/**
 * Translates PDF text selections with Google Translate.
 * Privacy: selected text is sent out only after the user clicks the
 * "Translate with Google" button — never while selecting or hovering.
 */
export default function SelectionTranslator() {
  const [selection, setSelection] = useState<TextSelection | null>(null);
  const [result, setResult] = useState<TranslationResult | null>(null);
  const requestId = useRef(0);
  const activeText = useRef("");

  useEffect(() => {
    let timer = 0;
    const clear = () => {
      window.clearTimeout(timer);
      activeText.current = "";
      requestId.current++;
      setSelection(null);
      setResult(null);
    };
    const readSelection = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) {
        if (!insidePopup(sel?.anchorNode ?? null)) clear();
        return;
      }
      const range = sel.getRangeAt(0);
      if (!isInTextLayer(range.startContainer) || !isInTextLayer(range.endContainer)) {
        // Keep the popup while the user selects/copies text inside it.
        if (!insidePopup(sel.anchorNode) && !insidePopup(sel.focusNode)) clear();
        return;
      }
      const text = sel.toString().replace(/\u00ad/g, "").replace(/\s+/g, " ").trim();
      if (!text) {
        if (!insidePopup(sel.anchorNode)) clear();
        return;
      }
      if (activeText.current === text) return;
      activeText.current = text;
      requestId.current++;
      setResult(null);
      setSelection({ text: text.slice(0, MAX_CHARS), rect: range.getBoundingClientRect() });
    };
    const scheduleRead = (delay: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(readSelection, delay);
    };
    // Mouse release reads immediately; selectionchange catches keyboard selections.
    const onMouseUp = (event: MouseEvent) => {
      if (!insidePopup(event.target)) scheduleRead(10);
    };
    const onSelectionChange = () => scheduleRead(180);
    const onMouseDown = (event: MouseEvent) => {
      if (!insidePopup(event.target)) clear();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") clear();
    };
    const onScroll = (event: Event) => {
      if (!insidePopup(event.target)) clear();
    };
    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, []);

  const translate = async () => {
    if (!selection) return;
    const sel = window.getSelection();
    const current =
      sel && !sel.isCollapsed
        ? sel.toString().replace(/\u00ad/g, "").replace(/\s+/g, " ").trim().slice(0, MAX_CHARS)
        : "";
    // Never send stale text if the selection was cleared without a mouse-down.
    if (current !== selection.text) {
      activeText.current = "";
      requestId.current++;
      setSelection(null);
      setResult(null);
      return;
    }
    const id = ++requestId.current;
    const target = browserLanguage();
    setResult({ status: "loading" });
    try {
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: selection.text, target }),
      });
      const data = (await res.json()) as TranslationResponse;
      if (id !== requestId.current) return;
      if (!res.ok || typeof data.translated !== "string") throw new Error(data.error || "Translation failed");
      setResult({ status: "done", text: data.translated, from: data.detectedSource || "" });
    } catch (err) {
      if (id === requestId.current) {
        setResult({ status: "error", text: err instanceof Error ? err.message : "Translation failed" });
      }
    }
  };

  if (!selection) return null;
  const target = browserLanguage();
  const popupWidth = Math.min(360, window.innerWidth - 24);
  const popupHeight = 280; // header + max body height below
  const placeAbove =
    selection.rect.bottom + popupHeight > window.innerHeight &&
    selection.rect.top > popupHeight + 10;
  const position = {
    left: Math.max(12, Math.min(selection.rect.left, window.innerWidth - popupWidth - 12)),
    top: placeAbove
      ? selection.rect.top - 10
      : Math.max(12, Math.min(selection.rect.bottom + 10, window.innerHeight - popupHeight)),
    transform: placeAbove ? "translateY(-100%)" : undefined,
  } as const;

  if (!result) {
    return (
      <div
        data-selection-translator
        style={position}
        className="fixed z-[100] overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-raised)] shadow-[var(--shadow-nav)]"
      >
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={translate}
          className="px-3 py-1.5 text-[12px] font-medium text-[var(--ink-900)] hover:bg-[var(--surface-sunken)]"
        >
          Translate with Google
        </button>
      </div>
    );
  }

  let badge = "Google Translate";
  let body: ReactNode;
  if (result.status === "loading") {
    body = <span className="text-[12px] text-[var(--ink-500)]">Translating…</span>;
  } else if (result.status === "error") {
    body = <span className="text-[12px] text-rose-600">{result.text}</span>;
  } else {
    const source = result.from || "";
    const sourceName = source ? languageName(source, target) : "";
    badge = (sourceName ? sourceName + " → " : "") + languageName(target, target);
    const sourceNorm = selection.text.replace(/\s+/g, " ").trim().toLowerCase();
    const outputNorm = (result.text || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (source && sameLanguage(source, target)) {
      body = <span className="text-[12px] text-[var(--ink-500)]">Text is already in your language.</span>;
    } else if (!outputNorm || outputNorm === sourceNorm) {
      body = (
        <span className="text-[12px] text-[var(--ink-500)]">
          No translatable text found (formula, symbol or proper noun).
        </span>
      );
    } else {
      body = <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--ink-900)]">{result.text}</p>;
    }
  }

  return (
    <div
      data-selection-translator
      style={position}
      className="fixed z-[100] w-[360px] max-w-[calc(100vw-24px)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] text-[var(--ink-900)] shadow-[var(--shadow-nav)]"
    >
      <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-3 py-2 text-[11px] font-semibold text-[var(--ink-500)]">
        <span className="shrink-0">Google Translate</span>
        {badge && (
          <span className="truncate rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] text-blue-700 dark:bg-blue-950 dark:text-blue-300">
            {badge}
          </span>
        )}
        <button
          type="button"
          onClick={() => {
            activeText.current = "";
            requestId.current++;
            setSelection(null);
            setResult(null);
          }}
          className="ml-auto shrink-0 px-1 text-[16px] leading-none text-[var(--ink-500)] hover:text-[var(--ink-900)]"
          aria-label="Close translation"
        >
          ×
        </button>
      </div>
      <div className="max-h-[220px] overflow-auto px-3 py-2.5">{body}</div>
    </div>
  );
}
