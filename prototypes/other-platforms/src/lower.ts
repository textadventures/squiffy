// Lowers the compiler's output (a CompileSuccess) into the intermediate form in ir.ts.
//
// A section's compiled text is Markdown with Handlebars in it, and links are already helpers
// ({{section "Monday" text="Go"}}), so one Handlebars parse finds nearly everything. Infix
// expressions are rewritten into helper calls first, as the runtime does. What can't be lowered
// becomes an "unsupported" node, with a reason: that list is the portability check.

import Handlebars from "handlebars";
import type { CompileSuccess } from "squiffy-compiler";
import { rewriteInfixExpressions, rewriteValueExpression, splitSetters } from "squiffy-compiler/infix-expressions";
import { BUILT_IN_HELPERS } from "../../../compiler/src/helpers.js";
import { readTarget } from "../../../runtime/src/paths.js";
import type { Expr, Node, Passage, Section, Setter, Story, Target } from "./ir.js";

type AST = hbs.AST.Program;
type Statement = hbs.AST.Statement;
type ExprNode = hbs.AST.Expression;

// Helpers that only work out a value, which any target with a small VM can do
const VALUE_HELPERS = new Set([
    "abs", "add", "and", "array", "at", "capitalise", "capitalize", "ceil", "cond", "contains", "__contains",
    "__object", "count", "div", "eq", "first", "floor", "get", "gt", "gte", "indexof", "join", "last",
    "lastvisited", "length", "lookup", "lower", "lt", "lte", "max", "min", "mod", "mul", "ne", "not", "or",
    "range", "round", "seen", "slice", "sort", "sub", "upper", "visits",
    // Random, but still just values
    "random", "shuffle",
    // Lists of names
    "passages", "sections",
]);

// Helpers a target can leave out and still tell the story
const DROPPABLE_HELPERS: Record<string, string> = {
    music: "music", sound: "a sound", stopmusic: "music", stopsounds: "a sound", stop: "a sound",
    addclass: "a CSS class", removeclass: "a CSS class", toggleclass: "a CSS class", style: "CSS",
    headertitle: "the header's title", youtube: "a video",
};

// Built-in helpers this form can't express yet, and why
const UNSUPPORTED_HELPERS: Record<string, string> = {
    label: "replaces text already on the page",
    replace: "replaces text already on the page",
    live: "updates text already on the page",
    every: "runs on a timer",
    saves: "a link to the page's saved games",
    settings: "a link to the page's settings",
    deactivate: "not in the form yet",
    forget: "persistent attributes aren't in the form yet",
    tags: "not in the form yet",
    hasclass: "CSS classes",
    pop: "changes a list while working out a value",
    log: "writes to the browser's console",
    rotate: "a link that changes its own text",
    sequence: "a link that changes its own text",
};

class Lowerer {
    // The text being lowered, so problems can quote it
    private lines: string[] = [];

    constructor(private readonly expressions: boolean) {}

    // Roughly what the author wrote (after infix rewriting), for the report
    source(node: hbs.AST.Node): string {
        const { start, end } = node.loc;
        const lines = this.lines.slice(start.line - 1, end.line);
        if (!lines.length) return node.type;
        lines[lines.length - 1] = lines[lines.length - 1].substring(0, end.column);
        lines[0] = lines[0].substring(start.column);
        return lines.join(" ").replace(/\s+/g, " ").trim();
    }

    // Text with {{...}} in it, into nodes
    template(text: string): Node[] {
        let program: AST;
        let rewritten: string;
        try {
            rewritten = rewriteInfixExpressions(text);
            program = Handlebars.parse(rewritten);
        }
        catch (e) {
            return [unsupported("text", `doesn't parse: ${(e as Error).message.split("\n")[0]}`, text)];
        }
        const outer = this.lines;
        this.lines = rewritten.split("\n");
        try {
            return this.program(program);
        }
        finally {
            this.lines = outer;
        }
    }

    program(program: AST | undefined): Node[] {
        if (!program) return [];
        const nodes: Node[] = [];
        for (const statement of program.body) {
            nodes.push(...this.statement(statement));
        }
        return mergeText(nodes);
    }

    statement(s: Statement): Node[] {
        switch (s.type) {
            case "ContentStatement":
                return html((s as hbs.AST.ContentStatement).value);
            case "CommentStatement":
                return [];
            case "MustacheStatement":
                return this.mustache(s as hbs.AST.MustacheStatement);
            case "BlockStatement":
                return [this.block(s as hbs.AST.BlockStatement)];
            default:
                return [unsupported(s.type, "not in the form yet", this.source(s))];
        }
    }

    mustache(m: hbs.AST.MustacheStatement): Node[] {
        const name = pathName(m.path);
        const params = m.params;
        const hash = hashOf(m.hash);

        if (name == null) {
            return [unsupported("{{...}}", "a helper whose name is worked out", this.source(m))];
        }

        switch (name) {
            case "section":
            case "passage": {
                const target = stringLiteral(params[0]);
                if (target == null) {
                    return [unsupported(`{{${name}}}`, "a link whose target is worked out", this.source(m))];
                }
                const text = hash.text ? stringLiteral(hash.text) : target;
                if (text == null) {
                    return [unsupported(`{{${name}}}`, "link text that isn't text", this.source(m))];
                }
                const setText = hash.set ? stringLiteral(hash.set) : "";
                if (setText == null || setText.includes("{{")) {
                    return [unsupported(`{{${name}}}`, "setters with {{...}} in them", this.source(m))];
                }
                const setters = setText ? this.setters(setText) : [];
                if ("unsupported" in setters) return [setters.unsupported];
                return [{ k: "link", to: name, target, text: this.template(text), set: setters }];
            }
            case "set": {
                const attribute = stringLiteral(params[0]);
                if (attribute == null || params.length < 2) {
                    return [unsupported("{{set}}", "expected {{set \"name\" value}}", this.source(m))];
                }
                return [{ k: "set", setter: { op: "=", target: dottedTarget(attribute), value: this.expr(params[1]) } }];
            }
            case "unset": {
                const attribute = stringLiteral(params[0]);
                if (attribute == null) return [unsupported("{{unset}}", "expected {{unset \"name\"}}", this.source(m))];
                return [{ k: "set", setter: { op: "flag", target: dottedTarget(attribute), value: false } }];
            }
            case "inc":
            case "dec": {
                const attribute = stringLiteral(params[0]);
                if (attribute == null) return [unsupported(`{{${name}}}`, `expected {{${name} "name"}}`, this.source(m))];
                const amount: Expr = params[1] ? this.expr(params[1]) : { k: "lit", value: 1 };
                return [{ k: "set", setter: { op: name == "inc" ? "+=" : "-=", target: dottedTarget(attribute), value: amount } }];
            }
            case "append":
            case "prepend":
            case "remove": {
                const attribute = stringLiteral(params[0]);
                if (attribute == null || params.length < 2) {
                    return [unsupported(`{{${name}}}`, `expected {{${name} "list" value}}`, this.source(m))];
                }
                return [{ k: "set", setter: { op: name, target: dottedTarget(attribute), value: this.expr(params[1]) } }];
            }
            case "clear":
                return [{ k: "clear" }];
            case "goto": {
                const target = stringLiteral(params[0]);
                if (target == null) return [unsupported("{{goto}}", "a target that's worked out", this.source(m))];
                return [{ k: "goto", target, ...(hash.after ? { after: this.expr(hash.after) } : {}) }];
            }
            case "embed":
                return [this.embed(m, [])];
            case "content":
                return [{ k: "content" }];
            case "restart": {
                const text = hash.text ? stringLiteral(hash.text) : "Restart";
                if (text == null) return [unsupported("{{restart}}", "link text that isn't text", this.source(m))];
                return [{ k: "restart", text: this.template(text) }];
            }
            case "style":
                return [this.style(m, [])];
            case "live": {
                // Without the page, a {{live}} can only show the value as it is now
                const attribute = stringLiteral(params[0]);
                if (attribute == null || Object.keys(hash).length) {
                    return [unsupported("{{live}}", "shows a section or passage again when an attribute changes", this.source(m))];
                }
                return [
                    { k: "show", expr: { k: "attr", ...dottedTarget(attribute) } },
                    { k: "dropped", what: "updating a {{live}}", source: this.source(m) },
                ];
            }
        }

        if (name in DROPPABLE_HELPERS) {
            return [{ k: "dropped", what: DROPPABLE_HELPERS[name], source: this.source(m) }];
        }
        if (name in UNSUPPORTED_HELPERS) {
            return [unsupported(`{{${name}}}`, UNSUPPORTED_HELPERS[name], this.source(m))];
        }
        if (params.length == 0 && Object.keys(hash).length == 0 && !BUILT_IN_HELPERS.has(name)) {
            // {{score}}, {{hero.name}}, {{this}}, {{@index}}
            return [{ k: "show", expr: this.expr(m.path) }];
        }
        if (VALUE_HELPERS.has(name)) {
            if (Object.keys(hash).length) {
                return [unsupported(`{{${name}}}`, `{{${name}}} with ${Object.keys(hash).join(", ")}=`, this.source(m))];
            }
            return [{ k: "show", expr: this.call(name, params, m) }];
        }
        if (!BUILT_IN_HELPERS.has(name)) {
            return [unsupported(`{{${name}}}`, "a helper from the story's JavaScript", this.source(m))];
        }
        return [unsupported(`{{${name}}}`, "not in the form yet", this.source(m))];
    }

    block(b: hbs.AST.BlockStatement): Node {
        const name = pathName(b.path);
        const params = b.params;
        switch (name) {
            case "if":
            case "unless": {
                const branches: { test: Expr; body: Node[] }[] = [];
                let current: hbs.AST.BlockStatement | null = b;
                let otherwise: Node[] = [];
                while (current) {
                    const currentName = pathName(current.path);
                    if (currentName != "if" && currentName != "unless") {
                        otherwise = [this.block(current)];
                        break;
                    }
                    const test = this.expr(current.params[0]);
                    branches.push({
                        test: currentName == "unless" ? { k: "call", fn: "not", args: [test] } : test,
                        body: this.program(current.program),
                    });
                    const inverse: hbs.AST.Program | undefined = current.inverse;
                    // {{else if}} is an inverse with just the next block in it
                    if (inverse && (inverse as any).chained && inverse.body[0]?.type == "BlockStatement") {
                        current = inverse.body[0] as hbs.AST.BlockStatement;
                    }
                    else {
                        otherwise = this.program(inverse);
                        current = null;
                    }
                }
                return { k: "if", branches, else: otherwise };
            }
            case "each":
                return { k: "each", over: this.expr(params[0]), body: this.program(b.program), else: this.program(b.inverse) };
            case "with":
                return { k: "with", value: this.expr(params[0]), body: this.program(b.program), else: this.program(b.inverse) };
            case "once":
            case "firsttime": {
                const named = params.length ? stringLiteral(params[0]) : undefined;
                const key = named ?? `${b.loc.start.line}:${b.loc.start.column}`;
                return { k: "once", key, body: this.program(b.program), else: this.program(b.inverse) };
            }
            case "embed":
                return this.embed(b, this.program(b.program));
            case "style":
                return this.style(b, this.program(b.program));
            case "animate": {
                const animation = stringLiteral(params[0]);
                if (animation == null) return unsupported("{{#animate}}", "an animation whose name is worked out", this.source(b));
                const hashParams: Record<string, Expr> = {};
                for (const [key, value] of Object.entries(hashOf(b.hash))) {
                    hashParams[key] = this.expr(value);
                }
                return { k: "animate", name: animation, params: hashParams, body: this.program(b.program) };
            }
        }
        if (name && name in UNSUPPORTED_HELPERS) {
            return unsupported(`{{#${name}}}`, UNSUPPORTED_HELPERS[name], this.source(b));
        }
        if (name && !BUILT_IN_HELPERS.has(name)) {
            return unsupported(`{{#${name}}}`, "a block helper from the story's JavaScript", this.source(b));
        }
        return unsupported(`{{#${name}}}`, "not in the form yet", this.source(b));
    }

    embed(node: hbs.AST.MustacheStatement | hbs.AST.BlockStatement, content: Node[]): Node {
        const target = stringLiteral(node.params[0]);
        if (target == null) return unsupported("{{embed}}", "a name that's worked out", this.source(node));
        const params: Record<string, Expr> = {};
        for (const [key, value] of Object.entries(hashOf(node.hash))) params[key] = this.expr(value);
        return { k: "embed", target, params, content };
    }

    style(node: hbs.AST.MustacheStatement | hbs.AST.BlockStatement, body: Node[]): Node {
        const classes = node.params.map(stringLiteral);
        if (classes.some(c => c == null)) return unsupported("{{style}}", "a class that's worked out", this.source(node));
        return { k: "style", classes: (classes as string[]).flatMap(c => c.split(/\s+/)).filter(Boolean), body };
    }

    expr(e: ExprNode | undefined): Expr {
        if (!e) return { k: "lit", value: null };
        switch (e.type) {
            case "StringLiteral":
                return { k: "lit", value: (e as hbs.AST.StringLiteral).value };
            case "NumberLiteral":
                return { k: "lit", value: (e as hbs.AST.NumberLiteral).value };
            case "BooleanLiteral":
                return { k: "lit", value: (e as hbs.AST.BooleanLiteral).value };
            case "NullLiteral":
            case "UndefinedLiteral":
                return { k: "lit", value: null };
            case "PathExpression": {
                const p = e as hbs.AST.PathExpression;
                if (p.data) return { k: "data", name: p.parts.join(".") };
                if (/^(this\b|\.\/)/.test(p.original) || p.original == ".") return { k: "this", path: p.parts };
                const [name, ...path] = p.parts;
                return { k: "attr", name, path };
            }
            case "SubExpression": {
                const s = e as hbs.AST.SubExpression;
                const name = pathName(s.path) ?? "?";
                return this.call(name, s.params, s);
            }
            default:
                return { k: "call", fn: `unsupported:${e.type}`, args: [] };
        }
    }

    call(name: string, params: ExprNode[], node: hbs.AST.Node): Expr {
        if (!VALUE_HELPERS.has(name)) {
            // Not a node, as it's inside a value: the report finds these by their name
            return { k: "call", fn: `unsupported:${name}`, args: [{ k: "lit", value: this.source(node) }] };
        }
        return { k: "call", fn: name, args: params.map(p => this.expr(p)) };
    }

    // @set lines, or a link's set=
    setters(text: string): Setter[] | { unsupported: Node } {
        const list = this.expressions ? splitSetters(text) : text.split(",").map(s => s.trim());
        const result: Setter[] = [];
        for (const item of list) {
            const setter = this.setter(item);
            if ("unsupported" in setter) return setter;
            result.push(setter);
        }
        return result;
    }

    setter(text: string): Setter | { unsupported: Node } {
        const fail = (reason: string) => ({ unsupported: unsupported("setter", reason, text) });
        if (!this.expressions) return this.setterWithoutExpression(text);

        const target = readTarget(text);
        const textMatch = target && /^\s*:=(.*)$/.exec(target.rest);
        if (target && textMatch) {
            return { op: ":=", target: this.target(target), text: this.template(textMatch[1]) };
        }
        const match = target && /^\s*([+\-*/]?)=(?!=)(.*)$/.exec(target.rest);
        if (target && match) {
            const value = this.valueExpression(match[2]);
            if (!value) return fail("the value doesn't parse");
            return { op: `${match[1]}=` as "=", target: this.target(target), value };
        }
        const not = /^\s*not\s+/.exec(text);
        const flag = readTarget(not ? text.substring(not[0].length) : text);
        if (!flag || flag.rest.trim()) return fail("expected an attribute name");
        return { op: "flag", target: this.target(flag), value: !not };
    }

    // Squiffy 6's rules, for a story with no squiffy.json
    setterWithoutExpression(text: string): Setter {
        const name = "([\\p{L}\\p{N}_]*)";
        let m = new RegExp(`^${name}\\s*:=(.*)$`, "u").exec(text);
        if (m) return { op: ":=", target: { name: m[1], path: [] }, text: this.template(m[2]) };
        m = new RegExp(`^${name}\\s*=\\s*(.*)$`, "u").exec(text);
        if (m) return { op: "=", target: { name: m[1], path: [] }, value: v6Value(m[2]) };
        m = new RegExp(`^${name}\\s*([+\\-*/])=\\s*(.*)$`, "u").exec(text);
        if (m) return { op: `${m[2]}=` as "+=", target: { name: m[1], path: [] }, value: v6Value(m[3].trim(), true) };
        // Anything else sets a flag, named by the whole text, as Squiffy 6's runtime does: even
        // "you find a lamp", which is usually a mistake
        const not = text.startsWith("not ");
        const flag = not ? text.substring(4) : text;
        return { op: "flag", target: { name: flag, path: [] }, value: !not };
    }

    target(t: NonNullable<ReturnType<typeof readTarget>>): Target {
        return {
            name: t.attribute,
            path: t.segments.map(s => "name" in s ? s.name : this.valueExpression(s.index) ?? { k: "lit", value: null }),
        };
    }

    // The right-hand side of a setter, as the runtime's evaluate() works it out
    valueExpression(text: string): Expr | null {
        try {
            const program = Handlebars.parse(`{{__value ${rewriteValueExpression(text)}}}`);
            return this.expr((program.body[0] as hbs.AST.MustacheStatement).params[0]);
        }
        catch {
            return null;
        }
    }
}

// Squiffy 6's right-hand sides: true, false, a number, @attribute, or else text
function v6Value(rhs: string, numbersOnly = false): Expr {
    if (rhs.startsWith("@")) return { k: "attr", name: rhs.substring(1), path: [] };
    if (!numbersOnly && (rhs == "true" || rhs == "false")) return { k: "lit", value: rhs == "true" };
    if (rhs != "" && !isNaN(rhs as any)) return { k: "lit", value: parseFloat(rhs) };
    return { k: "lit", value: rhs };
}

// Simple HTML that has a Markdown equivalent
const MARKDOWN_TAGS: Record<string, [string, string]> = {
    b: ["**", "**"], strong: ["**", "**"], i: ["_", "_"], em: ["_", "_"],
    p: ["\n\n", "\n\n"], hr: ["\n\n---\n\n", ""],
    h1: ["\n\n# ", "\n\n"], h2: ["\n\n## ", "\n\n"], h3: ["\n\n### ", "\n\n"],
    h4: ["\n\n#### ", "\n\n"], h5: ["\n\n##### ", "\n\n"], h6: ["\n\n###### ", "\n\n"],
};

const DROPPED_TAGS: Record<string, string> = {
    audio: "a sound", video: "a video", iframe: "an embedded page",
    a: "a link to a web page", script: "JavaScript", style: "CSS",
};

// Content between the Handlebars: Markdown, with any HTML taken out. Simple tags become Markdown,
// and <input data-attribute> is line input. Other tags are left out, which loses what they did
// (a <span class>, a <div style>), but keeps the text inside them.
function html(text: string): Node[] {
    const nodes: Node[] = [];
    // A <style> or <script>'s contents aren't shown
    const hidden = /<(style|script)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
    const hiddenMatches = [...text.matchAll(hidden)];
    if (hiddenMatches.length) {
        let last = 0;
        for (const m of hiddenMatches) {
            nodes.push(...html(text.substring(last, m.index)));
            nodes.push({ k: "dropped", what: DROPPED_TAGS[m[1].toLowerCase()], source: m[0].substring(0, 60) });
            last = m.index! + m[0].length;
        }
        nodes.push(...html(text.substring(last)));
        return nodes;
    }
    const tag = /<(\/?)([a-zA-Z][\w-]*)\b([^>]*)>/g;
    let last = 0;
    for (const m of text.matchAll(tag)) {
        if (m.index! > last) nodes.push({ k: "text", markdown: text.substring(last, m.index) });
        last = m.index! + m[0].length;
        const attributes = Object.fromEntries([...m[3].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)].map(a => [a[1].toLowerCase(), a[2] ?? a[3] ?? a[4]]));
        const tagName = m[2].toLowerCase();
        const closing = m[1] == "/";
        if (tagName == "br") {
            nodes.push({ k: "break" });
        }
        else if (tagName == "img") {
            nodes.push({ k: "image", src: attributes.src ?? "", ...(attributes.alt ? { alt: attributes.alt } : {}) });
        }
        else if (tagName in MARKDOWN_TAGS) {
            nodes.push({ k: "text", markdown: MARKDOWN_TAGS[tagName][closing ? 1 : 0] });
        }
        else if (tagName == "input" && (attributes["data-attribute"] || attributes.id) && !/^(button|submit|checkbox|radio|hidden)$/i.test(attributes.type ?? "")) {
            const to = attributes["data-section"] !== undefined ? { section: attributes["data-section"] }
                : attributes["data-passage"] !== undefined ? { passage: attributes["data-passage"] } : undefined;
            nodes.push({
                k: "input", attribute: attributes["data-attribute"] || attributes.id,
                ...(attributes.placeholder ? { placeholder: attributes.placeholder } : {}),
                ...(to ? { to } : {}),
            });
        }
        else if (!closing) {
            nodes.push({ k: "dropped", what: DROPPED_TAGS[tagName] ?? `HTML <${tagName}>`, source: m[0] });
        }
    }
    if (last < text.length) nodes.push({ k: "text", markdown: text.substring(last) });
    return nodes;
}

function mergeText(nodes: Node[]): Node[] {
    const result: Node[] = [];
    for (const node of nodes) {
        const previous = result[result.length - 1];
        if (node.k == "text" && previous?.k == "text") {
            result[result.length - 1] = { k: "text", markdown: previous.markdown + node.markdown };
        }
        else {
            result.push(node);
        }
    }
    return result;
}

function unsupported(what: string, reason: string, sourceText: string): Node {
    return { k: "unsupported", what, reason, source: sourceText.length > 120 ? sourceText.substring(0, 117) + "..." : sourceText };
}

function pathName(e: ExprNode): string | null {
    return e.type == "PathExpression" ? (e as hbs.AST.PathExpression).original : null;
}

function stringLiteral(e: ExprNode | undefined): string | null {
    return e?.type == "StringLiteral" ? (e as hbs.AST.StringLiteral).value : null;
}

function hashOf(hash: hbs.AST.Hash | undefined): Record<string, ExprNode> {
    return Object.fromEntries((hash?.pairs ?? []).map(p => [p.key, p.value]));
}

function dottedTarget(attribute: string): { name: string; path: string[] } {
    const [name, ...path] = attribute.split(".");
    return { name, path };
}

interface OutputPassageLike {
    text?: string;
    clear?: boolean;
    repeat?: boolean;
    transition?: string;
    transitionTime?: number;
    leave?: string;
    leaveTime?: number;
    attributes?: string[];
    jsIndex?: number;
    music?: string | null;
    sounds?: string[];
    classes?: string[];
}

function lowerPassage(lowerer: Lowerer, name: string, p: OutputPassageLike): Passage {
    const notes: Node[] = [];
    const setters: Setter[] = [];
    for (const attribute of p.attributes ?? []) {
        const setter = lowerer.setter(attribute);
        if ("unsupported" in setter) notes.push(setter.unsupported);
        else setters.push(setter);
    }
    if (p.jsIndex !== undefined) notes.push(unsupported("JavaScript", "a section or passage's JavaScript", name));
    if (p.music !== undefined) notes.push({ k: "dropped", what: "music", source: `@music ${p.music ?? "stop"}` });
    for (const sound of p.sounds ?? []) notes.push({ k: "dropped", what: "a sound", source: `@sound ${sound}` });
    for (const cls of p.classes ?? []) notes.push({ k: "dropped", what: "a CSS class", source: `@class ${cls}` });
    return {
        name,
        text: p.text ? lowerer.template(p.text) : [],
        setters,
        clear: !!p.clear,
        repeat: !!p.repeat,
        ...(p.transition ? { transition: { name: p.transition, ...(p.transitionTime ? { time: p.transitionTime } : {}) } } : {}),
        ...(p.leave ? { leave: { name: p.leave, ...(p.leaveTime ? { time: p.leaveTime } : {}) } } : {}),
        notes,
    };
}

export function lower(compiled: CompileSuccess): Story {
    const story = compiled.output.story;
    const lowerer = new Lowerer(!!story.expressions);
    const notes: Node[] = [];
    if (story.uiJsIndex !== undefined) notes.push(unsupported("@ui", "the story's JavaScript", "@ui"));
    if (story.panels?.length) notes.push({ k: "dropped", what: "panels", source: "squiffy.json panels" });
    if (story.settings?.length) notes.push({ k: "dropped", what: "the player's settings", source: "squiffy.json settings" });

    const sections: Section[] = Object.entries(story.sections).map(([name, section]) => ({
        ...lowerPassage(lowerer, name, section),
        passages: Object.entries(section.passages ?? {}).map(([passageName, passage]) => lowerPassage(lowerer, passageName, passage)),
        passageCount: section.passageCount ?? 0,
    }));
    return { start: story.start, sections, notes };
}
