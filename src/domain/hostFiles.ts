import { t } from "../i18n/locale";

export type BrowserFileCategory = "image" | "video" | "audio" | "html" | "markdown" | "other";

const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|heic|heif|avif|svg|bmp|ico)$/i;
const VIDEO_EXT = /\.(?:mp4|mov|m4v|webm|mkv|ogv)$/i;
const AUDIO_EXT = /\.(?:mp3|m4a|wav|aac|ogg|oga|flac|opus)$/i;
const HTML_EXT = /\.(?:html?|xhtml)$/i;
const MD_EXT = /\.(?:md|mdx|markdown)$/i;

export function classifyFileName(name: string): BrowserFileCategory {
  if (IMAGE_EXT.test(name)) return "image";
  if (VIDEO_EXT.test(name)) return "video";
  if (AUDIO_EXT.test(name)) return "audio";
  if (HTML_EXT.test(name)) return "html";
  if (MD_EXT.test(name)) return "markdown";
  return "other";
}

export function normalizeHostPath(path: string): string {
  const cleaned = path.replace(/\/+$/, "");
  return cleaned || "/";
}

export function parentDirPath(path: string): string {
  const normalized = normalizeHostPath(path);
  if (normalized === "/") return "/";
  const idx = normalized.lastIndexOf("/");
  return idx <= 0 ? "/" : normalized.slice(0, idx);
}

export function joinHostPath(dir: string, name: string): string {
  if (name.startsWith("/")) return normalizeHostPath(name);
  const base = normalizeHostPath(dir);
  return base === "/" ? `/${name}` : `${base}/${name}`;
}

export function relativeToRoot(root: string, target: string): string {
  const normRoot = normalizeHostPath(root);
  const normTarget = normalizeHostPath(target);
  if (normTarget === normRoot) return ".";
  const prefix = normRoot === "/" ? "/" : `${normRoot}/`;
  return normTarget.startsWith(prefix) ? normTarget.slice(prefix.length) : normTarget;
}

const pngHeader = [137, 80, 78, 71, 13, 10, 26, 10];

export function decodeBase64ImageUrl(base64: string, fallbackMime?: string): string | undefined {
  if (!base64) return undefined;
  try {
    const head = atob(base64.slice(0, 24));
    const mime = head.startsWith(String.fromCharCode(...pngHeader)) ? "image/png"
      : head.startsWith("\xff\xd8\xff") ? "image/jpeg"
        : (head.startsWith("GIF87a") || head.startsWith("GIF89a")) ? "image/gif"
          : head.startsWith("RIFF") && head.slice(8, 12) === "WEBP" ? "image/webp"
            : head.slice(4, 8) === "ftyp" && /^(heic|heix|mif1|msf1|avif)$/.test(head.slice(8, 12))
              ? (head.slice(8, 12) === "avif" ? "image/avif" : "image/heic")
              : fallbackMime;
    return mime ? `data:${mime};base64,${base64}` : undefined;
  } catch {
    return undefined;
  }
}

export function basenameFromPath(path?: string): string {
  if (!path) return t("画像", "Image");
  const parts = path.split(/[/\\]/).filter(Boolean);
  return parts.at(-1) || t("画像", "Image");
}
