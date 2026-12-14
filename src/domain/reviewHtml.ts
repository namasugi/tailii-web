// A preview is a read-only artifact. All controls and positions belong to the card UI.
const htmlTags = new Set([
  "abbr", "address", "article", "aside", "b", "bdi", "bdo", "blockquote", "br", "button", "caption",
  "cite", "code", "col", "colgroup", "data", "dd", "del", "details", "dfn", "div", "dl", "dt", "em",
  "fieldset", "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header",
  "hgroup", "hr", "i", "img", "input", "ins", "kbd", "label", "legend", "li", "main", "mark",
  "meter", "nav", "ol", "optgroup", "option", "output", "p", "picture", "pre", "progress", "q",
  "rp", "rt", "ruby", "s", "samp", "section", "select", "small", "span", "strong", "style", "sub",
  "summary", "sup", "table", "tbody", "td", "textarea", "tfoot", "th", "thead", "time", "tr", "u",
  "ul", "var", "wbr",
]);
const removed = new Set(["applet", "audio", "base", "embed", "frame", "frameset", "iframe", "link",
  "meta", "noframes", "noscript", "object", "script", "source", "template", "title", "track", "video"]);
const allowedAttrs = new Set([
  "alt", "checked", "class", "cols", "colspan", "dir", "disabled", "for", "height", "hidden", "id",
  "lang", "max", "maxlength", "min", "multiple", "name", "open", "placeholder", "readonly", "role",
  "rows", "rowspan", "selected", "size", "span", "start", "step", "style", "title", "type", "value", "width",
]);
const embeddedImage = /^data:image\/(?:png|jpeg|gif|webp|bmp|avif|svg\+xml);base64,[a-z0-9+/]+={0,2}$/i;

export const reviewHtmlCsp = [
  "default-src 'none'", "script-src 'none'", "connect-src 'none'", "style-src 'unsafe-inline'",
  "img-src data:", "font-src data:", "form-action 'none'", "base-uri 'none'", "object-src 'none'",
].join("; ");

export function buildReviewHtml(raw: string, owner: Document = document): string {
  // A template parses into an inert document before any element can request a resource.
  const template = owner.createElement("template");
  template.innerHTML = raw;
  for (const node of Array.from(template.content.querySelectorAll("*"))) {
    const tag = node.localName;
    if (node.namespaceURI !== "http://www.w3.org/1999/xhtml" || removed.has(tag)) {
      node.remove();
      continue;
    }
    if (!htmlTags.has(tag)) {
      // Strip links and unrecognized containers while keeping their visual contents.
      node.replaceWith(...Array.from(node.childNodes));
      continue;
    }
    for (const attribute of Array.from(node.attributes)) {
      if (allowedAttrs.has(attribute.name) || /^aria-[a-z-]+$/.test(attribute.name)) continue;
      if (tag === "img" && attribute.name === "src" && embeddedImage.test(attribute.value)) continue;
      node.removeAttribute(attribute.name);
    }
    if (tag === "input" && ["file", "image", "reset", "submit"].includes(node.getAttribute("type")?.toLowerCase() ?? "")) {
      node.setAttribute("type", "button");
    }
    if (["button", "input", "select", "textarea", "summary"].includes(tag)) node.setAttribute("tabindex", "-1");
  }
  return '<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<meta http-equiv="Content-Security-Policy" content="' + reviewHtmlCsp + '">'
    + '<style>html{font:16px system-ui,sans-serif;color:#171513;background:#fff;color-scheme:light}body{margin:0}</style></head>'
    + '<body inert>' + template.innerHTML + '</body></html>';
}
