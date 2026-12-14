import { createSignal } from "solid-js";
import type { BrowserStorage } from "../domain/sessionFilters";

export type Locale = "ja" | "en";

export const LOCALE_STORAGE_KEY = "tailii.web.locale.v1";

function safeBrowserStorage(): BrowserStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function normalizeStoredLocale(raw: string | null | undefined): Locale | undefined {
  if (raw === "ja" || raw === "en") return raw;
  return undefined;
}

export function detectInitialLocale(storage?: BrowserStorage, navLang?: string): Locale {
  try {
    const saved = normalizeStoredLocale(storage?.getItem(LOCALE_STORAGE_KEY));
    if (saved) return saved;
  } catch {
    // Ignore storage read errors in restricted environments.
  }

  const candidate = navLang !== undefined
    ? navLang
    : typeof window !== "undefined"
      ? globalThis.navigator?.language
      : undefined;

  if (typeof candidate === "string" && candidate.trim().toLowerCase().startsWith("en")) {
    return "en";
  }
  return "ja";
}

function applyDocumentLang(next: Locale): void {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = next;
  }
}

export interface LocaleControllerOptions {
  storage?: BrowserStorage;
  navigatorLanguage?: string;
}

export function createLocaleController(options: LocaleControllerOptions = {}) {
  const defaultStorage = options.storage;
  const [currentLocale, setCurrentLocale] = createSignal<Locale>(
    detectInitialLocale(defaultStorage, options.navigatorLanguage),
  );

  function locale(): Locale {
    return currentLocale();
  }

  function setLocale(next: Locale, storage: BrowserStorage | undefined = defaultStorage): void {
    if (currentLocale() !== next) setCurrentLocale(next);
    try {
      storage?.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Keep in-memory locale even if persistence fails.
    }
    applyDocumentLang(next);
  }

  function syncDocumentLang(): void {
    applyDocumentLang(currentLocale());
  }

  function t(ja: string, en: string): string {
    return currentLocale() === "en" ? en : ja;
  }

  function intlLocale(loc?: Locale): string {
    return (loc ?? currentLocale()) === "en" ? "en-US" : "ja-JP";
  }

  function formatLocaleTime(date: Date, formatOptions?: Intl.DateTimeFormatOptions): string {
    return new Intl.DateTimeFormat(
      intlLocale(),
      formatOptions ?? { hour: "2-digit", minute: "2-digit" },
    ).format(date);
  }

  function formatLocaleDateTime(date: Date, formatOptions?: Intl.DateTimeFormatOptions): string {
    return new Intl.DateTimeFormat(
      intlLocale(),
      formatOptions ?? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" },
    ).format(date);
  }

  return {
    locale,
    setLocale,
    syncDocumentLang,
    t,
    intlLocale,
    formatLocaleTime,
    formatLocaleDateTime,
  };
}

const defaultController = createLocaleController({ storage: safeBrowserStorage() });

export function locale(): Locale {
  return defaultController.locale();
}

export function setLocale(next: Locale, storage?: BrowserStorage): void {
  defaultController.setLocale(next, storage ?? safeBrowserStorage());
}

export function syncDocumentLang(): void {
  defaultController.syncDocumentLang();
}

export function t(ja: string, en: string): string {
  return defaultController.t(ja, en);
}

export function intlLocale(loc?: Locale): string {
  return defaultController.intlLocale(loc);
}

export function formatLocaleTime(date: Date, options?: Intl.DateTimeFormatOptions): string {
  return defaultController.formatLocaleTime(date, options);
}

export function formatLocaleDateTime(date: Date, options?: Intl.DateTimeFormatOptions): string {
  return defaultController.formatLocaleDateTime(date, options);
}
