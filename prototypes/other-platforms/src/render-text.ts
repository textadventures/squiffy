// Renders a section or passage's text when the story is compiled, as the runtime renders it when
// it's shown: Markdown with marked, then the HTML as a browser reads it (with jsdom), walked the
// way --play reads the page. The dynamic parts (links, {{name}}, {{#if}}...) are placeholders in
// the Markdown, put back where they land, so the result is a flat stream of styled text, breaks
// and dynamic parts (see Node in ir.ts).

import { JSDOM } from "jsdom";
import * as marked from "marked";
import type { Node, Style } from "./ir.js";

const document = new JSDOM("").window.document;

// A placeholder in the Markdown: private-use characters around its number
export const placeholder = (n: number) => `${n}`;
const PLACEHOLDERS = /(\d+)/g;

const BLOCK_ELEMENTS = new Set([
    "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DIV", "DL", "DT", "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER",
    "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "TABLE",
    "TR", "UL",
]);

// Elements whose meaning the form keeps, as a style or a break
const UNDERSTOOD = new Set([
    ...BLOCK_ELEMENTS, "B", "STRONG", "I", "EM", "U", "S", "DEL", "STRIKE", "CODE", "BR", "IMG", "INPUT", "TEXTAREA",
    "TBODY", "THEAD", "TD", "TH", "SPAN", "CENTER", "FONT",
]);

const STYLES: Record<string, Style> = {
    B: { bold: true }, STRONG: { bold: true }, I: { italic: true }, EM: { italic: true }, U: { underline: true },
    S: { strike: true }, DEL: { strike: true }, STRIKE: { strike: true }, CODE: { code: true }, PRE: { code: true },
    H1: { heading: 1 }, H2: { heading: 2 }, H3: { heading: 3 }, H4: { heading: 4 }, H5: { heading: 5 }, H6: { heading: 6 },
};

const isHidden = (element: Element) => {
    if (element.hasAttribute("hidden")) return true;
    const style = (element as HTMLElement).style;
    return !!style && style.display == "none";
};

const hasStyle = (style: Style) => Object.keys(style).length > 0;

export function renderText(markdown: string, placeholders: Node[][], inline: boolean): Node[] {
    const html = inline ? marked.parseInline(markdown, { async: false }) : marked.parse(markdown, { async: false });
    const template = document.createElement("template");
    template.innerHTML = html;
    const out: Node[] = [];
    const used = new Set<number>();
    const dropped = new Set<string>();

    const emitPlaceholder = (n: number, style: Style) => {
        used.add(n);
        const nodes = placeholders[n] ?? [];
        if (hasStyle(style)) out.push({ k: "format", style, body: nodes });
        else out.push(...nodes);
    };

    const text = (value: string, style: Style) => {
        value = value.replace(/\s+/g, " ");
        let last = 0;
        for (const m of value.matchAll(PLACEHOLDERS)) {
            if (m.index! > last) out.push({ k: "text", text: value.substring(last, m.index), ...(hasStyle(style) ? { style } : {}) });
            emitPlaceholder(Number(m[1]), style);
            last = m.index! + m[0].length;
        }
        if (last < value.length) out.push({ k: "text", text: value.substring(last), ...(hasStyle(style) ? { style } : {}) });
    };

    const walk = (node: globalThis.Node, style: Style) => {
        if (node.nodeType == 3) {
            text(node.textContent ?? "", style);
            return;
        }
        if (node.nodeType == 8) {
            // In an HTML comment, nothing is shown, but the runtime has already run the
            // Handlebars in it, so its setters still happen
            for (const m of (node.textContent ?? "").matchAll(PLACEHOLDERS)) {
                used.add(Number(m[1]));
                out.push(...(placeholders[Number(m[1])] ?? []).filter(n => n.k == "set"));
            }
            return;
        }
        if (node.nodeType != 1 && node.nodeType != 11) return;
        if (node.nodeType == 11) {
            for (const child of node.childNodes) walk(child, style);
            return;
        }
        const element = node as Element;
        const tag = element.tagName;
        if (tag == "SCRIPT" || tag == "STYLE" || tag == "TEMPLATE" || isHidden(element)) {
            if (tag == "SCRIPT" || tag == "STYLE") out.push({ k: "dropped", what: tag == "SCRIPT" ? "JavaScript" : "CSS", source: `<${tag.toLowerCase()}>` });
            return;
        }
        const ph = element.getAttribute("data-placeholder");
        if (tag == "A" && ph !== null) {
            const nodes = placeholders[Number(ph)] ?? [];
            if (nodes.length == 1 && nodes[0].k == "link") {
                // The link's text, rendered here, inside the link
                const outer = out.splice(0);
                for (const child of element.childNodes) walk(child, {});
                nodes[0].text = mergeText(out.splice(0));
                out.push(...outer);
                used.add(Number(ph));
                if (hasStyle(style)) out.push({ k: "format", style, body: nodes });
                else out.push(...nodes);
                return;
            }
            emitPlaceholder(Number(ph), style);
            return;
        }
        if (tag == "BR") {
            out.push({ k: "break" });
            return;
        }
        if (tag == "IMG") {
            const alt = element.getAttribute("alt");
            out.push({ k: "image", src: element.getAttribute("src") ?? "", ...(alt ? { alt } : {}) });
            return;
        }
        if (tag == "INPUT" || tag == "TEXTAREA") {
            const attribute = element.getAttribute("data-attribute") || element.id;
            const type = (element.getAttribute("type") ?? "text").toLowerCase();
            if (attribute && (tag == "TEXTAREA" || !/^(button|submit|checkbox|radio|hidden|range|color|file)$/.test(type))) {
                const section = element.getAttribute("data-section"), passage = element.getAttribute("data-passage");
                const to = section !== null ? { section } : passage !== null ? { passage } : undefined;
                const placeholderText = element.getAttribute("placeholder");
                out.push({
                    k: "input", attribute,
                    ...(placeholderText ? { placeholder: placeholderText } : {}),
                    ...(to ? { to } : {}),
                    ...(tag == "TEXTAREA" ? { multiline: true } : {}),
                });
            }
            else {
                out.push({ k: "dropped", what: `HTML <${tag.toLowerCase()}${type ? ` type=${type}` : ""}>`, source: element.outerHTML.substring(0, 80) });
            }
            return;
        }
        if (tag == "A" && element.hasAttribute("href")) dropped.add("a link to a web page");
        else if (!UNDERSTOOD.has(tag) && tag != "A") dropped.add(`HTML <${tag.toLowerCase()}>`);

        const block = BLOCK_ELEMENTS.has(tag);
        if (block) out.push({ k: "break" });
        if (tag == "LI") out.push({ k: "item" });
        const inner = STYLES[tag] ? { ...style, ...STYLES[tag] } : style;
        for (const child of element.childNodes) walk(child, inner);
        if (block) out.push(tag == "P" || tag.startsWith("H") && tag.length == 2 ? { k: "para" } : { k: "break" });
    };
    walk(template.content, {});

    for (const what of dropped) out.push({ k: "dropped", what, source: what });
    // A placeholder that didn't come out as text is in an HTML attribute, such as
    // <span class="{{mood}}">, where the form can't keep it
    placeholders.forEach((nodes, n) => {
        // Showing a value there, in a link to a web page or an image's address, is lost with
        // the element. A setter or a link there can't be lowered.
        if (!used.has(n) && nodes.every(node => node.k == "show" || node.k == "text" || node.k == "dropped")) {
            out.push({ k: "dropped", what: "{{...}} in an HTML attribute", source: "" });
        }
        else if (!used.has(n)) {
            const at = html.indexOf(placeholder(n));
            const source = at >= 0 ? html.substring(Math.max(0, html.lastIndexOf("<", at)), at + 20).replace(/\uE000(\d+)\uE001/g, "{{...}}") : "";
            out.push({ k: "unsupported", what: "{{...}} in HTML", reason: "a dynamic part inside an HTML tag", source });
        }
    });
    return mergeText(out);
}

function sameStyle(a?: Style, b?: Style) {
    return JSON.stringify(a ?? {}) == JSON.stringify(b ?? {});
}

function mergeText(nodes: Node[]): Node[] {
    const result: Node[] = [];
    for (const node of nodes) {
        const previous = result[result.length - 1];
        if (node.k == "text" && previous?.k == "text" && sameStyle(node.style, previous.style)) {
            result[result.length - 1] = { ...previous, text: previous.text + node.text };
        }
        else {
            result.push(node);
        }
    }
    return result;
}
