// Writes Inform 6 source for the Z-machine (version 5) from the intermediate form: the story's
// tables and a routine for each section and passage's setters and text, followed by
// runtime.inf, which they call. A proof of concept: a later version could write Z-code directly.

import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import type { Expr, Node, Passage, Setter, Story, Style, Target } from "../ir.js";

export class NotSupported extends Error {}

const RUNTIME = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "runtime.inf"), "utf8");

// Inform 6 string literals: ~ is a double quote, and ^, ~, @ and \ need escaping. Typographic
// punctuation becomes plain ASCII, as retro machines don't have it; other characters are Unicode
// escapes, which the Inform compiler adds to the story's character table.
const TYPOGRAPHIC: Record<string, string> = {
    "‘": "'", "’": "'", "“": "\"", "”": "\"", "–": "-", "—": "--",
    "…": "...", " ": " ", "•": "*",
};
// The characters the Z-machine has without declaring them: ASCII, and its default table of
// accented Latin letters
const DEFAULT_EXTRA = new Set([..."äöüÄÖÜß»«ëïÿËÏáéíóúýÁÉÍÓÚÝàèìòùÀÈÌÒÙâêîôûÂÊÎÔÛåÅøØãñõÃÑÕæÆçÇþðÞÐ£œŒ¡¿"]);
// The Z-machine's character table holds 97 characters, 69 of which are the default ones
const MAX_DECLARED = 28;

// Characters beyond the default table, which are declared at the top of the story while there's
// room, and shown as "?" after that
export class Characters {
    readonly declared = new Set<string>();
    allows(ch: string): boolean {
        if (DEFAULT_EXTRA.has(ch) || this.declared.has(ch)) return true;
        if (this.declared.size >= MAX_DECLARED) return false;
        this.declared.add(ch);
        return true;
    }
}
let characters = new Characters();

export function informString(text: string): string {
    let out = "";
    const chars = [...text];
    for (const [index, ch] of chars.entries()) {
        // @@126 is a tilde, but takes any digits after it as part of the number, and @{7E} isn't
        // read as a tilde, so a tilde before a digit becomes a hyphen
        if (ch == "~") {
            out += /\d/.test(chars[index + 1] ?? "") ? "-" : "@@126";
            continue;
        }
        if (TYPOGRAPHIC[ch]?.length > 1) {
            out += informString(TYPOGRAPHIC[ch]).slice(1, -1);
            continue;
        }
        const c = TYPOGRAPHIC[ch] ?? ch;
        const code = c.codePointAt(0)!;
        // The Z-machine's characters are 16 bits, so emoji and the like can't be shown
        if (code > 0xFFFF) {
            out += "?";
            continue;
        }
        if (c == "\"") out += "~";
        // @{..} rather than @@.., which would take any digits after it as part of the number
        else if (c == "^") out += "@{5E}";
        else if (c == "@") out += "@{40}";
        else if (c == "\\") out += "@{5C}";
        else if (code < 32) out += " ";
        else if (code > 126) out += characters.allows(c) ? `@{${code.toString(16).toUpperCase()}}` : "?";
        else out += c;
    }
    return `"${out}"`;
}

const styleBits = (style?: Style) => (style?.bold || style?.heading ? 2 : 0) | (style?.italic || style?.underline ? 4 : 0) | (style?.code ? 8 : 0);

// Where an expression is: in an {{#each}}'s routine (where this, @index and @key are), or a
// {{#with}}'s (where this is), or neither
type Context = "each" | "with" | null;

class Emitter {
    private readonly names = new Map<string, number>();
    private readonly attrs = new Map<string, number>();
    private readonly constants = new Map<string, number>();
    private readonly constantInits: string[] = [];
    private readonly routines: string[] = [];
    private routineCount = 0;
    private onceCount = 0;

    constructor(private readonly story: Story) {
        for (const name of ["turns", "previous", "previous_section"]) this.attr(name);
    }

    name(name: string): number {
        let id = this.names.get(name);
        if (id === undefined) {
            id = this.names.size;
            this.names.set(name, id);
        }
        return id;
    }

    attr(name: string): number {
        let id = this.attrs.get(name);
        if (id === undefined) {
            id = this.attrs.size;
            this.attrs.set(name, id);
        }
        return id;
    }

    // A constant value, made once when the story starts
    constant(value: string | number): string {
        const key = typeof value + ":" + value;
        let id = this.constants.get(key);
        if (id === undefined) {
            id = this.constants.size;
            this.constants.set(key, id);
            this.constantInits.push(typeof value == "number" ? `Kh-->${id} = MkInt(${value});` : `Kh-->${id} = MkStr(${informString(value)});`);
        }
        return `(Kh-->${id})`;
    }

    newRoutine(prefix: string, params: string, body: string[]): string {
        const name = `${prefix}_${this.routineCount++}`;
        const locals = [params, body.some(line => line.includes("lk")) ? "lk" : ""].filter(Boolean).join(" ");
        this.routines.push(`[ ${name}${locals ? " " + locals : ""};\n${indent(body)}\n];`);
        return name;
    }

    // ---- Expressions ----

    expr(e: Expr, ctx: Context): string {
        switch (e.k) {
            case "lit":
                if (e.value === null) return "0";
                if (typeof e.value == "boolean") return e.value ? "2" : "1";
                if (typeof e.value == "number") {
                    const n = Math.trunc(e.value);
                    if (n < -32768 || n > 32767) throw new NotSupported(`the number ${e.value}, which is too big for 16 bits`);
                    return this.constant(n);
                }
                return this.constant(e.value);
            case "attr":
                return this.path(`GetA(${this.attr(e.name)})`, e.path);
            case "this":
                if (!ctx) return "0";
                return this.path("t", e.path);
            case "data":
                if (ctx != "each") return "0";
                switch (e.name) {
                    case "index": return "MkInt(i)";
                    case "key": return "k";
                    case "first": return "MkBool(i == 0)";
                    case "last": return "MkBool(HN-->c == 0)";
                }
                return "0";
            case "call":
                return this.call(e.fn, e.args, ctx);
        }
    }

    path(base: string, keys: string[]): string {
        return keys.reduce((o, key) => `OGet(${o}, ${this.constant(key)})`, base);
    }

    call(fn: string, args: Expr[], ctx: Context): string {
        const a = args.map(arg => this.expr(arg, ctx));
        const nameArg = () => {
            if (args[0]?.k != "lit" || typeof args[0].value != "string") throw new NotSupported(`(${fn}) with a name that's worked out`);
            return this.name(args[0].value);
        };
        switch (fn) {
            case "and":
            case "or":
                return a.slice(1).reduce((acc, x) => `F_${fn}(${acc}, ${x})`, a[0] ?? "2");
            case "array":
                return a.reduce((acc, x) => `LAdd(${acc}, ${x})`, "MkList()");
            case "__object": {
                let out = "MkObj()";
                for (let i = 0; i < a.length; i += 2) out = `OSet(${out}, ${a[i]}, ${a[i + 1] ?? "0"})`;
                return out;
            }
            case "seen":
            case "visits":
            case "lastvisited":
                return `F_${fn}(${nameArg()})`;
            case "get":
                return `GetA(${this.attr(String((args[0] as { value: unknown }).value))})`;
            case "contains":
                if (args[0]?.k == "lit" && typeof args[0].value == "string") return `F___contains(GetA(${this.attr(args[0].value)}), ${a[1]})`;
                return `F___contains(${a[0]}, ${a[1]})`;
            case "join":
                return `F_join(${a[0] ?? "0"}, ${a[1] ?? "0"}, ${a[2] ?? "0"})`;
            case "capitalize":
                return `F_capitalise(${a[0]})`;
            case "min":
            case "max":
                if (a.length != 2) throw new NotSupported(`(${fn}) with ${a.length} values`);
                return `F_${fn}(${a.join(", ")})`;
        }
        const known = ["not", "cond", "eq", "ne", "gt", "lt", "gte", "lte", "add", "sub", "mul", "div", "mod", "abs", "upper", "lower",
            "capitalise", "length", "lookup", "__contains", "first", "last", "random"];
        if (!known.includes(fn)) throw new NotSupported(`(${fn}) isn't in the Z-machine runtime yet`);
        return `F_${fn}(${a.join(", ")})`;
    }

    // ---- Setters ----

    target(target: Target, ctx: Context): [string, string, string] {
        if (target.path.length > 2) throw new NotSupported("a setter more than two levels into an object");
        const keys = target.path.map(k => typeof k == "string" ? this.constant(k) : this.expr(k, ctx));
        return [String(this.attr(target.name)), keys[0] ?? "0", keys[1] ?? "0"];
    }

    setter(s: Setter, ctx: Context): string {
        const t = this.target(s.target, ctx).join(", ");
        switch (s.op) {
            case "=":
                return `SetP(${t}, ${this.expr(s.value, ctx)});`;
            case "+=":
            case "-=":
            case "*=":
            case "/=":
                return `SetOp(${t}, '${s.op[0]}', ${this.expr(s.value, ctx)});`;
            case "flag":
                return `SetP(${t}, ${s.value ? 2 : 1});`;
            case ":=":
                return `SetP(${t}, RenderStr(${this.newRoutine("T", "", this.nodes(s.text, ctx))}));`;
            case "append":
            case "prepend":
            case "remove":
                return `ListOp(${t}, '${s.op[0]}', ${this.expr(s.value, ctx)});`;
        }
    }

    // ---- Text ----

    // top: a section or passage's whole text, where the start and end are the start and end of
    // a line. In an {{#if}}'s text and the like, they may be in the middle of one.
    nodes(nodes: Node[], ctx: Context, top = false): string[] {
        const atEnd = top ? linksAtEnd(nodes) : new Set<number>();
        return nodes.flatMap((node, i) => {
            this.ownLine = atEnd.has(i) && node.k != "format";
            // A link in a style, such as *[[Leave]]*, is the format node's one node
            if (atEnd.has(i) && node.k == "format") this.hideStyledLink = true;
            return this.node(node, ctx);
        });
    }

    // Whether the link being written is one of the links on lines of their own at the end of a
    // section or passage's text, which the list of choices comes straight after, so it's only
    // shown there. A link on its own line with more text after it is part of what's being said,
    // and stays.
    private ownLine = false;
    private hideStyledLink = false;

    node(node: Node, ctx: Context): string[] {
        switch (node.k) {
            case "text": {
                const out: string[] = [];
                const core = node.text.trim();
                if (/^\s/.test(node.text)) out.push("Sp();");
                if (core) out.push(`W(${informString(core)}, ${styleBits(node.style)});`);
                if (core && /\s$/.test(node.text)) out.push("Sp();");
                return out;
            }
            case "para":
                return ["Pa();"];
            case "break":
                return ["Br();"];
            case "item":
                return ["Item();"];
            case "show":
                return [`ShowV(${this.expr(node.expr, ctx)});`];
            case "format":
                return [`FPush(${styleBits(node.style)});`, ...this.nodes(node.body, ctx), "FPop();"];
            case "link": {
                const hide = this.ownLine || this.hideStyledLink ? 1 : 0;
                this.hideStyledLink = false;
                const setr = node.set.length ? this.newRoutine("L", "", node.set.map(s => this.setter(s, null))) : "0";
                const add = node.target === "" ? `LkAdd(LK_NOWHERE, 0, 0, ${hide})`
                    : `LkAdd(${node.to == "section" ? "LK_SECTION" : "LK_PASSAGE"}, ${this.name(node.target)}, ${setr}, ${hide})`;
                return [`lk = ${add};`, ...this.nodes(node.text, ctx), "LkEnd(lk);"];
            }
            case "restart":
                return [`lk = LkAdd(LK_RESTART, 0, 0, ${this.ownLine ? 1 : 0});`, ...this.nodes(node.text, ctx), "LkEnd(lk);"];
            case "input": {
                const out = [`AskIn(${this.attr(node.attribute)}, ${node.placeholder ? informString(node.placeholder) : "0"});`];
                if (node.to) {
                    const [kind, target] = "section" in node.to ? ["LK_SECTION", node.to.section] : ["LK_PASSAGE", node.to.passage];
                    out.push(`InGo(${kind}, ${this.name(target)});`);
                }
                return out;
            }
            case "if": {
                const out: string[] = [];
                node.branches.forEach((branch, i) => {
                    out.push(`${i ? "else " : ""}if (Truthy(${this.expr(branch.test, ctx)})) {`, indent(this.nodes(branch.body, ctx)), "}");
                });
                if (node.else.length) out.push("else {", indent(this.nodes(node.else, ctx)), "}");
                return out;
            }
            case "each": {
                const routine = this.newRoutine("E", "o c i t k", [
                    "if ((Type(o) == T_LIST or T_OBJ) && HV-->o) {",
                    "    for (c = HV-->o : c : c = HN-->c) {",
                    "        t = HV-->c;",
                    "        if (Type(o) == T_OBJ) k = HK-->c; else k = MkInt(i);",
                    indent(this.nodes(node.body, "each"), 2),
                    "        i++;",
                    "    }",
                    "}",
                    ...(node.else.length ? ["else {", indent(this.nodes(node.else, ctx)), "}"] : []),
                ]);
                return [`${routine}(${this.expr(node.over, ctx)});`];
            }
            case "with": {
                const routine = this.newRoutine("Wi", "t", [
                    "if (Truthy(t)) {", indent(this.nodes(node.body, "with")), "}",
                    ...(node.else.length ? ["else {", indent(this.nodes(node.else, ctx)), "}"] : []),
                ]);
                return [`${routine}(${this.expr(node.value, ctx)});`];
            }
            case "once":
                return [`if (Once(${this.onceCount++})) {`, indent(this.nodes(node.body, ctx)), "}",
                    ...(node.else.length ? ["else {", indent(this.nodes(node.else, ctx)), "}"] : [])];
            case "set":
                return [this.setter(node.setter, ctx)];
            case "clear":
                return ["ClearScr(); LkReset();"];
            case "goto":
                return [`Goto(${this.name(node.target)});`];
            case "embed": {
                const out: string[] = [];
                const params = Object.entries(node.params);
                for (const [key, value] of params) out.push(`ScopePush(${this.attr(key)}, ${this.expr(value, ctx)});`);
                if (node.content.length) out.push(`ContentPush(${this.newRoutine("C", "", this.nodes(node.content, ctx))});`);
                out.push(`Embed(${this.name(node.target)});`);
                if (params.length) out.push(`ScopeTop = ScopeTop - ${params.length};`);
                if (node.content.length) out.push("ContentTop--;");
                return out;
            }
            case "content":
                return ["Content();"];
            case "style":
                return this.nodes(node.body, ctx);
            case "animate":
                if (node.name == "typewriter") return ["TypeStart();", ...this.nodes(node.body, ctx), "TypeEnd();"];
                if (node.name == "continue") return [...this.nodes(node.body, ctx), "Pause();"];
                return this.nodes(node.body, ctx);
            case "image":
                return node.alt ? [`Picture(${informString(node.alt)});`] : [];
            case "dropped":
                return [];
            case "unsupported":
                throw new NotSupported(`${node.what}: ${node.reason}`);
        }
    }

    passageRoutines(p: Passage): [string, string] {
        for (const note of p.notes) if (note.k == "unsupported") throw new NotSupported(`${note.what}: ${note.reason}`);
        const st = this.newRoutine("St", "", p.setters.map(s => this.setter(s, null)));
        const tx = this.newRoutine("Tx", "", this.nodes(p.text, null, true));
        return [st, tx];
    }

    emit(): string {
        for (const note of this.story.notes) if (note.k == "unsupported") throw new NotSupported(`${note.what}: ${note.reason}`);
        const sections = this.story.sections;
        const passages = sections.flatMap((s, i) => s.passages.map(p => ({ p, section: i })));
        const masterIndex = sections.findIndex(s => s.name == "");

        const sectionRoutines = sections.map(s => this.passageRoutines(s));
        const passageRoutines = passages.map(({ p }) => this.passageRoutines(p));
        const sectionNames = sections.map(s => this.name(s.name));
        const passageNames = passages.map(({ p }) => this.name(p.name));
        const start = this.name(this.story.start);

        // @1, @2... passages
        const turnNumbers = passages.map(({ p }) => /^@(\d+)$/.exec(p.name)).filter(m => m).map(m => Number(m![1]));
        const maxTurn = Math.max(0, ...turnNumbers);
        const turnNames = Array.from({ length: maxTurn + 1 }, (_, i) => turnNumbers.includes(i) ? this.name(`@${i}`) : -1);
        const special = (name: string) => passages.some(({ p }) => p.name == name) ? this.name(name) : -1;
        const nEmpty = special(""), nAfter = special("@after"), nLast = special("@last");

        const names = [...this.names.keys()];
        const sectionOfName = names.map(name => sections.findIndex(s => s.name == name) + 1);
        // Two spare 0s at the end of each table, as an array with one number in it would be read as its size
        // and a negative number in brackets, as -1 -1 would be read as a subtraction
        const words = (values: (string | number)[]) => [...values, 0, 0].map(v => typeof v == "number" && v < 0 ? `(${v})` : v).join(" ");
        const bytes = (values: boolean[]) => [...values.map(v => v ? 1 : 0), 0, 0].join(" ");

        return [
            "! Generated by the Squiffy prototype's Z-machine backend (prototypes/other-platforms)",
            "Release 1;",
            "Serial \"" + new Date().toISOString().slice(2, 10).replace(/-/g, "") + "\";",
            `Constant MASTER ${masterIndex};`,
            `Constant NUM_SECTIONS ${sections.length};`,
            `Constant NUM_PASSAGES ${passages.length};`,
            `Constant NUM_NAMES ${Math.max(1, names.length)};`,
            `Constant NUM_ATTRS ${this.attrs.size};`,
            `Constant NUM_CONSTS ${Math.max(1, this.constants.size)};`,
            `Constant NUM_ONCE ${Math.max(1, this.onceCount)};`,
            `Constant START_NAME ${start};`,
            `Constant A_TURNS ${this.attr("turns")};`,
            `Constant A_PREVIOUS ${this.attr("previous")};`,
            `Constant A_PREVIOUS_SECTION ${this.attr("previous_section")};`,
            `Constant N_EMPTY ${nEmpty};`,
            `Constant N_AFTER ${nAfter};`,
            `Constant N_LAST ${nLast};`,
            `Constant MAX_TURN ${maxTurn};`,
            "",
            RUNTIME,
            "",
            "! ---- The story ----",
            "",
            `Array SecName --> ${words(sectionNames)};`,
            `Array SecSt --> ${words(sectionRoutines.map(r => r[0]))};`,
            `Array SecTx --> ${words(sectionRoutines.map(r => r[1]))};`,
            `Array SecClear -> ${bytes(sections.map(s => s.clear))};`,
            `Array SecCount --> ${words(sections.map(s => s.passageCount))};`,
            `Array PasSec --> ${words(passages.map(p => p.section))};`,
            `Array PasName --> ${words(passageNames)};`,
            `Array PasSt --> ${words(passageRoutines.map(r => r[0]))};`,
            `Array PasTx --> ${words(passageRoutines.map(r => r[1]))};`,
            `Array PasClear -> ${bytes(passages.map(({ p }) => p.clear))};`,
            `Array PasRepeat -> ${bytes(passages.map(({ p }) => p.repeat))};`,
            `Array SecOfName --> ${words(sectionOfName)};`,
            `Array NameStr --> ${[...names.map(informString), 0, 0].join(" ")};`,
            `Array TurnName --> ${words(turnNames)};`,
            "",
            `! Attributes: ${[...this.attrs.keys()].map((name, i) => `${i} ${name}`).join(", ")}`,
            "[ InitStory;",
            indent(this.constantInits),
            "];",
            "",
            ...this.routines,
            "",
        ].join("\n");
    }
}

// Whether nodes[i] has a line break, or the start or end of the text, on each side, ignoring spaces
function onOwnLine(nodes: Node[], i: number, top: boolean): boolean {
    const isSpace = (n: Node) => n.k == "text" && !n.text.trim();
    const isBreak = (n: Node | undefined, edge: boolean) => n === undefined ? edge : n.k == "para" || n.k == "break" || n.k == "item";
    let before = i - 1;
    while (before >= 0 && isSpace(nodes[before])) before--;
    let after = i + 1;
    while (after < nodes.length && isSpace(nodes[after])) after++;
    const prev = before >= 0 ? nodes[before] : undefined;
    const next = after < nodes.length ? nodes[after] : undefined;
    // A list item's text is the item, so a link that's all of one stays in the text
    return prev?.k != "item" && isBreak(prev, top) && (next === undefined ? top : next.k == "para" || next.k == "break");
}

// The links on lines of their own at the end of the text, with nothing after them but spaces and
// line breaks
function linksAtEnd(nodes: Node[]): Set<number> {
    const result = new Set<number>();
    for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i];
        if ((n.k == "text" && !n.text.trim()) || n.k == "para" || n.k == "break" || n.k == "dropped") continue;
        const isLink = n.k == "link" || n.k == "restart" || (n.k == "format" && n.body.length == 1 && n.body[0].k == "link");
        if (isLink && onOwnLine(nodes, i, true)) {
            result.add(i);
            continue;
        }
        break;
    }
    return result;
}

function indent(lines: string[] | string, levels = 1): string {
    const pad = "    ".repeat(levels);
    return (Array.isArray(lines) ? lines : [lines]).join("\n").split("\n").map(line => line ? pad + line : line).join("\n");
}

// testing: typewriter text is shown at once (dfrotz shows the line so far again each time it
// waits for a key), and links at the end of the text are shown in it too, as the interpreter
// shows them, for comparing transcripts
// c64: smaller tables, for the room a C64 interpreter (Ozmoo) has for the story's memory
export function emitInform(story: Story, testing = false, c64 = false): string {
    characters = new Characters();
    const settings = [
        ...(testing ? ["Constant TESTING;"] : []),
        ...(c64 ? ["Constant HEAP_SIZE 1800;", "Constant POOL_HALF 1500;", "Constant BUF_SIZE 600;", "Constant TYPE_BUF_SIZE 1500;", "Constant LINK_BUF_SIZE 200;"] : []),
    ];
    const source = settings.map(line => line + "\n").join("") + new Emitter(story).emit();
    if (!characters.declared.size) return source;
    const table = [...characters.declared].map(c => `'@{${c.codePointAt(0)!.toString(16).toUpperCase()}}'`).join(" ");
    return `Zcharacter table + ${table};\n${source}`;
}
