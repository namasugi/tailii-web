import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserStorage } from "../src/domain/sessionFilters";
import {
  createLocaleController,
  detectInitialLocale,
  formatLocaleDateTime,
  formatLocaleTime,
  intlLocale,
  locale,
  LOCALE_STORAGE_KEY,
  setLocale,
  syncDocumentLang,
  t,
} from "../src/i18n/locale";

function memoryStorage(initial: Record<string, string> = {}): BrowserStorage & { map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("i18n locale module", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setLocale("ja", memoryStorage());
  });

  it("defaults to ja in Node environments without window", () => {
    expect(typeof window).toBe("undefined");
    expect(detectInitialLocale()).toBe("ja");
    expect(locale()).toBe("ja");
  });

  it("detects locale from saved storage before navigator language", () => {
    const jaSaved = memoryStorage({ [LOCALE_STORAGE_KEY]: "ja" });
    const enSaved = memoryStorage({ [LOCALE_STORAGE_KEY]: "en" });
    const invalidSaved = memoryStorage({ [LOCALE_STORAGE_KEY]: "fr" });

    expect(detectInitialLocale(jaSaved, "en-US")).toBe("ja");
    expect(detectInitialLocale(enSaved, "ja-JP")).toBe("en");
    expect(detectInitialLocale(invalidSaved, "en-GB")).toBe("en");
    expect(detectInitialLocale(invalidSaved, "ja-JP")).toBe("ja");
  });

  it("detects en/ja from navigator.language when window exists", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { language: "en-US" });
    expect(detectInitialLocale(memoryStorage())).toBe("en");

    vi.stubGlobal("navigator", { language: "EN-gb" });
    expect(detectInitialLocale(memoryStorage())).toBe("en");

    vi.stubGlobal("navigator", { language: "ja-JP" });
    expect(detectInitialLocale(memoryStorage())).toBe("ja");
  });

  it("handles storage read/write errors gracefully", () => {
    const brokenStorage: BrowserStorage = {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("quota exceeded");
      },
    };
    expect(detectInitialLocale(brokenStorage, "en-US")).toBe("en");
    const ctrl = createLocaleController({ storage: brokenStorage, navigatorLanguage: "ja" });
    expect(() => ctrl.setLocale("en")).not.toThrow();
    expect(ctrl.locale()).toBe("en");
  });

  it("persists setLocale to storage and updates document.documentElement.lang", () => {
    const storage = memoryStorage();
    const doc = { documentElement: { lang: "ja" } };
    vi.stubGlobal("document", doc);

    setLocale("en", storage);
    expect(locale()).toBe("en");
    expect(storage.map.get(LOCALE_STORAGE_KEY)).toBe("en");
    expect(doc.documentElement.lang).toBe("en");

    doc.documentElement.lang = "";
    syncDocumentLang();
    expect(doc.documentElement.lang).toBe("en");

    setLocale("ja", storage);
    expect(locale()).toBe("ja");
    expect(storage.map.get(LOCALE_STORAGE_KEY)).toBe("ja");
    expect(doc.documentElement.lang).toBe("ja");
  });

  it("switches t(), intlLocale(), and date/time formatting reactively", () => {
    const sample = new Date("2026-06-15T09:30:00Z");

    setLocale("ja", memoryStorage());
    expect(t("保存", "Save")).toBe("保存");
    expect(intlLocale()).toBe("ja-JP");
    expect(intlLocale("en")).toBe("en-US");
    expect(formatLocaleTime(sample, { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })).toBe("09:30");
    expect(formatLocaleDateTime(sample, { month: "short", day: "numeric", timeZone: "UTC" })).toContain("6");

    setLocale("en", memoryStorage());
    expect(t("保存", "Save")).toBe("Save");
    expect(intlLocale()).toBe("en-US");
    expect(intlLocale("ja")).toBe("ja-JP");
    expect(formatLocaleDateTime(sample, { month: "short", day: "numeric", timeZone: "UTC" })).toContain("Jun");
  });
});
