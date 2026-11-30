// Markdown into plain text, as a text-only target shows it, and as --play prints it: paragraphs
// with a blank line between them, "- " for list items, and links in [brackets]. Links and text
// boxes are markers in the Markdown (see Interpreter), filled in here.

import * as marked from "marked";

type Token = marked.Token;

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", "#39": "'", apos: "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(#?\w+);/g, (m, e) => entities[e] ?? (e.startsWith("#") ? String.fromCodePoint(parseInt(e.substring(1))) : m));

function inline(tokens: Token[] | undefined): string {
    let out = "";
    for (const t of tokens ?? []) {
        switch (t.type) {
            case "text":
                out += "tokens" in t && t.tokens ? inline(t.tokens) : decode(t.text);
                break;
            case "strong":
            case "em":
            case "del":
            case "link":
                out += inline(t.tokens);
                break;
            case "codespan":
                out += decode(t.text);
                break;
            case "br":
                out += "\n";
                break;
            case "image":
                out += `[image: ${t.text || t.href}]`;
                break;
            case "escape":
                out += t.text;
                break;
            case "html":
                break;
            default:
                out += "raw" in t ? t.raw : "";
        }
    }
    return out;
}

function block(tokens: Token[]): string {
    let out = "";
    for (const t of tokens) {
        switch (t.type) {
            case "paragraph":
            case "heading":
                out += "\n" + inline(t.tokens) + "\n\n";
                break;
            case "text":
                out += ("tokens" in t && t.tokens ? inline(t.tokens) : decode(t.text)) + "\n";
                break;
            case "list":
                out += "\n";
                for (const item of (t as marked.Tokens.List).items) out += "- " + block(item.tokens).trim() + "\n";
                out += "\n";
                break;
            case "blockquote":
                out += "\n" + block(t.tokens ?? []) + "\n";
                break;
            case "code":
                out += "\n" + t.text + "\n\n";
                break;
            case "hr":
                out += "\n";
                break;
            case "table": {
                const table = t as marked.Tokens.Table;
                out += "\n" + [table.header, ...table.rows].map(row => row.map(cell => inline(cell.tokens)).join(" ")).join("\n") + "\n\n";
                break;
            }
            case "space":
            case "html":
                break;
            default:
                out += "raw" in t ? t.raw : "";
        }
    }
    return out;
}

// As --play tidies its text: one space between words, no spaces at the ends of lines, and at most
// one blank line in a row
export const tidy = (text: string) => text
    .split("\n").map(line => line.replace(/\s+/g, " ").trim()).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

// Markers: \u0001<n>\u0002 is the nth placeholder
export const marker = (n: number) => `\u0001${n}\u0002`;

export function plainText(markdown: string, placeholders: string[]): string {
    const text = block(marked.lexer(markdown));
    return tidy(text.replace(/\u0001(\d+)\u0002/g, (_, n) => placeholders[Number(n)] ?? ""));
}

export function plainInline(markdown: string): string {
    return tidy(inline(marked.Lexer.lexInline(markdown))).replace(/\s+/g, " ");
}
