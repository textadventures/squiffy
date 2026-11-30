// A text interpreter of the intermediate form, with no DOM: the seed of #667's runtime, and of
// what a target such as the Z-machine has to do. It follows the runtime's rules for going to a
// section, showing a passage, clicking a link and counting turns and visits
// (runtime/src/squiffy.runtime.ts), so compare.ts can check it against --play.

import type { Expr, Node, Passage, Section, Setter, Story, Target } from "./ir.js";
import { tidy } from "./tidy.js";
import { HELPERS, show, toNumber, truthy, type HelperHost } from "./values.js";

// Something the interpreter can't do: the story can't be played any further here
export class Unsupported extends Error {}

export interface Choice {
    number: number;
    text: string;
    section?: string;
    passage?: string;
    // Text the player clicks to carry on, from {{#animate "continue"}}
    continue?: boolean;
}

export interface Step {
    went: { section: string; passage?: string }[];
    cleared: boolean;
    text: string;
    errors: string[];
}

interface Link {
    text: string;
    kind: "section" | "passage" | "continue";
    target: string;
    set: Setter[];
    // A text box that goes somewhere when Enter is pressed
    input?: string;
    disabled: boolean;
    // A link after an {{#animate "continue"}} can't be clicked until that's clicked
    waitsFor?: Link;
}

const active = (link: Link) => !link.disabled && (!link.waitsFor || link.waitsFor.disabled);

// What {{name}} looks in, innermost first: the item in an {{#each}} or {{#with}}, an
// {{embed}}'s parameters, and then the story's attributes
interface Frame {
    context: unknown;
    data?: Record<string, unknown>;
    // In an {{embed}}: what {{content}} shows
    content?: () => string;
}

const MAX_GOTOS = 100;

export class Interpreter implements HelperHost {
    private attrs: Record<string, unknown> = {};
    private readonly sectionsByName = new Map<string, Section>();
    private links: Link[] = [];
    private shownInputs: string[] = [];
    private readonly inputs: Record<string, string> = {};
    private step: Step & { chunks: string[] } = { went: [], cleared: false, text: "", errors: [], chunks: [] };
    private gotoPending: string | null = null;
    // Where the text being shown is from, for {{#once}}'s memory
    private source = "";
    // The last {{#animate "continue"}} in the section, and how deep in {{#animate}}s the text
    // being shown is
    private continueLink: Link | null = null;
    private animating = 0;

    constructor(private readonly story: Story, readonly random: () => number = Math.random) {
        for (const section of story.sections) this.sectionsByName.set(section.name, section);
    }

    // ---- HelperHost ----

    get(name: string): unknown {
        return this.attrs[name] ?? null;
    }

    has(name: string): boolean {
        return this.attrs[name] !== undefined && this.attrs[name] !== null;
    }

    seen(name: string): boolean {
        return ((this.attrs._seen_sections as string[]) ?? []).includes(name);
    }

    visits(name: string): number {
        return ((this.attrs._visits as Record<string, number>) ?? {})[name] ?? 0;
    }

    lastVisited(name: string): number {
        const last = (this.attrs._lastvisit as Record<string, number>) ?? {};
        return name in last ? (this.attrs.turns as number ?? 0) - last[name] : -1;
    }

    section(): string {
        return this.attrs._section as string;
    }

    passages(): string[] {
        throw new Unsupported("(passages)");
    }

    sections(): string[] {
        throw new Unsupported("(sections)");
    }

    // ---- Playing ----

    attributes(): Record<string, unknown> {
        return Object.fromEntries(Object.entries(this.attrs).filter(([k]) => !k.startsWith("_")));
    }

    begin(start = this.story.start): Step {
        return this.newStep(() => this.go(start));
    }

    setInput(attribute: string, value: string) {
        this.inputs[attribute] = value;
    }

    choices(): Choice[] {
        return this.links.filter(active).map((l, i) => ({
            number: i + 1,
            text: l.input ? `Press Enter in the text box for ${l.input}` : l.text,
            // A link with no target ([[]] or []) goes nowhere, so --play gives it none
            ...(l.kind == "continue" ? { continue: true } : l.target === "" ? {} : l.kind == "section" ? { section: l.target } : { passage: l.target }),
        }));
    }

    // A choice's number on the Z-machine, where links are numbered in the order they're shown in
    // the section, apart from text boxes that go somewhere when Enter is pressed, and
    // {{#animate "continue"}}, which is a pause for a key there
    linkNumber(number: number): number {
        const link = this.links.filter(active)[number - 1];
        return this.links.filter(l => !l.input && l.kind != "continue").indexOf(link) + 1;
    }

    choose(number: number): Step {
        const link = this.links.filter(active)[number - 1];
        if (!link) throw new Error(`There's no choice ${number}`);
        // A link to a section or passage that doesn't exist does nothing at all: it isn't a turn,
        // and its setters don't run (#704)
        if (link.target !== "" && (link.kind == "section" ? !this.sectionsByName.has(link.target) : link.kind == "passage" && !this.findPassage(link.target))) {
            return this.newStep(() => {});
        }
        if (link.kind == "continue") {
            // The animations queued behind it play: no new text
            link.disabled = true;
            return this.newStep(() => {});
        }
        return this.newStep(() => {
            if (link.input) this.set(link.input, this.inputs[link.input] ?? "");
            this.set("turns", toNumber("turns", this.attrs.turns) + 1);
            if (link.kind == "passage") {
                if (!this.isRepeat(link.target)) {
                    link.disabled = true;
                    this.set("_turncount", toNumber("_turncount", this.attrs._turncount) + 1);
                }
                this.runSetters(link.set);
                // A link with no target is a turn, and runs its setters, but goes nowhere
                if (link.target !== "") this.showPassage(link.target);
            }
            else {
                this.runSetters(link.set);
                if (link.target !== "") this.go(link.target);
            }
        });
    }

    private newStep(fn: () => void): Step {
        this.step = { went: [], cleared: false, text: "", errors: [], chunks: [] };
        fn();
        for (let hops = 0; this.gotoPending !== null; hops++) {
            if (hops >= MAX_GOTOS) throw new Unsupported("a {{goto}} loop");
            const target = this.gotoPending;
            this.gotoPending = null;
            this.go(target);
        }
        const { chunks, ...step } = this.step;
        return { ...step, text: tidy(chunks.filter(c => c).join("\n\n")) };
    }

    private go(name: string) {
        const section = this.sectionsByName.get(name);
        if (!section) return;
        // Text boxes keep what was typed when the player leaves their section
        for (const attribute of this.shownInputs) this.set(attribute, this.inputs[attribute] ?? "");
        this.shownInputs = [];
        const before = this.attrs._section;
        if (before !== undefined && before !== null) {
            this.set("previous", this.attrs._passage ?? before);
            this.set("previous_section", before);
        }
        if (this.attrs._passage !== undefined && this.attrs._passage !== null) this.set("_passage", null);
        this.set("_section", name);
        if (this.attrs.turns === undefined) this.set("turns", 0);
        this.setSeen(name);
        const master = this.sectionsByName.get("");
        if (master?.clear || section.clear) this.clearScreen();
        this.links = [];
        this.continueLink = null;
        this.step.went.push({ section: name });
        if (master) this.run(master, "[[]]");
        this.run(section, `[[${name}]]`);
        this.set("_turncount", 0);
    }

    private showPassage(name: string) {
        const section = this.sectionsByName.get(this.attrs._section as string)!;
        const master = this.sectionsByName.get("");
        const find = (s: Section | undefined, n: string) => s?.passages.find(p => p.name == n);
        const passage = find(section, name) ?? find(master, name);
        if (!passage) throw new Error(`No passage named ${name}`);
        this.set("previous", this.attrs._passage ?? this.attrs._section);
        this.set("_passage", name);
        this.setSeen(name);

        const runs: [Passage, string][] = [];
        const add = (p: Passage | undefined, source: string) => {
            if (p) runs.push([p, source]);
        };
        const here = `[[${section.name}]]`;
        add(find(master, ""), "[[]][]");
        add(find(section, ""), `${here}[]`);
        add(passage, `${here}[${name}]`);
        add(find(section, "@after"), `${here}[@after]`);
        add(find(master, "@after"), "[[]][@after]");
        if (!passage.repeat) {
            const turn = `@${this.attrs._turncount}`;
            add(find(section, turn), `${here}[${turn}]`);
            if (toNumber("_turncount", this.attrs._turncount) >= section.passageCount) add(find(section, "@last"), `${here}[@last]`);
        }
        if (runs.some(([p]) => p.clear)) {
            this.clearScreen();
            this.links = [];
        }
        this.step.went.push({ section: section.name, passage: name });
        for (const [p, source] of runs) this.run(p, source);
    }

    private findPassage(name: string): Passage | undefined {
        const section = this.sectionsByName.get(this.attrs._section as string);
        return section?.passages.find(p => p.name == name) ?? this.sectionsByName.get("")?.passages.find(p => p.name == name);
    }

    private isRepeat(name: string): boolean {
        const section = this.sectionsByName.get(this.attrs._section as string);
        const inSection = section?.passages.find(p => p.name == name);
        if (inSection) return inSection.repeat;
        return !!this.sectionsByName.get("")?.passages.find(p => p.name == name)?.repeat;
    }

    private setSeen(name: string) {
        const seen = [...((this.attrs._seen_sections as string[]) ?? [])];
        const visits = { ...((this.attrs._visits as Record<string, number>) ?? {}) };
        visits[name] = (visits[name] ?? 0) + 1;
        this.set("_visits", visits);
        this.set("_lastvisit", { ...((this.attrs._lastvisit as Record<string, number>) ?? {}), [name]: this.attrs.turns ?? 0 });
        if (!seen.includes(name)) this.set("_seen_sections", [...seen, name]);
    }

    private clearScreen() {
        this.step.chunks = [];
        this.step.cleared = true;
    }

    private run(p: Passage, source: string) {
        const blocker = p.notes.find(n => n.k == "unsupported");
        if (blocker && blocker.k == "unsupported") throw new Unsupported(`${blocker.what}: ${blocker.reason}`);
        this.runSetters(p.setters);
        this.source = source;
        let text: string;
        try {
            text = this.render(p.text, [{ context: this.attrs }]);
        }
        catch (e) {
            if (e instanceof Unsupported) throw e;
            const message = (e as Error).message;
            this.step.errors.push(message);
            text = `ERROR: ${message}`;
        }
        this.step.chunks.push(tidy(text));
    }

    private runSetters(setters: Setter[]) {
        for (const setter of setters) {
            try {
                this.applySetter(setter, [{ context: this.attrs }]);
            }
            catch (e) {
                if (e instanceof Unsupported) throw e;
                this.step.errors.push((e as Error).message);
            }
        }
    }

    // ---- Text ----

    // Nodes into plain text, as --play shows it: links in [brackets], and a blank line between
    // paragraphs. A {{clear}} empties the screen, and this text so far.
    private render(nodes: Node[], frames: Frame[]): string {
        let out = "";
        for (const node of nodes) {
            switch (node.k) {
                case "text":
                    out += node.text;
                    break;
                case "para":
                    out += "\n\n";
                    break;
                case "item":
                    out += "- ";
                    break;
                case "format":
                    out += this.render(node.body, frames);
                    break;
                case "show":
                    out += show(this.eval(node.expr, frames));
                    break;
                case "break":
                    out += "\n";
                    break;
                case "image":
                    // As --play shows one
                    out += `[image: ${node.alt || node.src}]`;
                    break;
                case "link": {
                    const text = inline(this.render(node.text, frames));
                    const link = this.addLink({ text, kind: node.to, target: node.target, set: node.set, disabled: false });
                    out += link.waitsFor ? text : `[${text}]`;
                    break;
                }
                case "restart":
                    // Like the page's Restart button, so not one of the story's choices
                    out += inline(this.render(node.text, frames));
                    break;
                case "input": {
                    this.shownInputs.push(node.attribute);
                    if (node.to) {
                        const kind = "section" in node.to ? "section" : "passage";
                        const target = "section" in node.to ? node.to.section : node.to.passage;
                        this.addLink({ text: "", kind, target, set: [], input: node.attribute, disabled: false });
                    }
                    out += `[text box for ${node.attribute}${node.to ? ", Enter to go on" : ""}]`;
                    break;
                }
                case "if": {
                    const branch = node.branches.find(b => truthy(this.eval(b.test, frames)));
                    out += this.render(branch ? branch.body : node.else, frames);
                    break;
                }
                case "each": {
                    const over = this.eval(node.over, frames);
                    const entries: [string | number, unknown][] = Array.isArray(over) ? over.map((v, i) => [i, v])
                        : over && typeof over == "object" ? Object.entries(over) : [];
                    if (!entries.length) {
                        out += this.render(node.else, frames);
                        break;
                    }
                    entries.forEach(([key, value], index) => {
                        const data = { index, key, first: index == 0, last: index == entries.length - 1 };
                        out += this.render(node.body, [{ context: value, data }, ...frames]);
                    });
                    break;
                }
                case "with": {
                    const value = this.eval(node.value, frames);
                    out += truthy(value) ? this.render(node.body, [{ context: value }, ...frames]) : this.render(node.else, frames);
                    break;
                }
                case "once": {
                    const key = `${this.source}:${node.key}`;
                    const shown = (this.attrs._once as string[]) ?? [];
                    if (shown.includes(key)) {
                        out += this.render(node.else, frames);
                    }
                    else {
                        this.set("_once", [...shown, key]);
                        out += this.render(node.body, frames);
                    }
                    break;
                }
                case "set":
                    this.applySetter(node.setter, frames);
                    break;
                case "clear":
                    this.clearScreen();
                    this.links = [];
                    this.continueLink = null;
                    out = "";
                    break;
                case "goto":
                    if (!this.sectionsByName.has(node.target)) throw new Error(`there is no section called "${node.target}"`);
                    this.gotoPending ??= node.target;
                    break;
                case "embed": {
                    const section = this.sectionsByName.get(this.attrs._section as string);
                    const master = this.sectionsByName.get("");
                    const target = section?.passages.find(p => p.name == node.target)
                        ?? master?.passages.find(p => p.name == node.target)
                        ?? this.sectionsByName.get(node.target);
                    if (!target) break;
                    const params = Object.fromEntries(Object.entries(node.params).map(([k, v]) => [k, this.eval(v, frames)]));
                    const content = () => this.render(node.content, frames);
                    out += this.render(target.text, [{ context: params, content }, ...frames]);
                    break;
                }
                case "content": {
                    const frame = frames.find(f => f.content);
                    out += frame ? frame.content!() : show(this.lookup("content", frames));
                    break;
                }
                case "style":
                    out += this.render(node.body, frames);
                    break;
                case "animate": {
                    this.animating++;
                    try {
                        if (node.name == "continue") {
                            const text = inline(this.render(node.body, frames));
                            const link = this.addLink({ text, kind: "continue", target: "", set: [], disabled: false });
                            this.continueLink = link;
                            out += link.waitsFor ? text : `[${text}]`;
                        }
                        else {
                            out += this.render(node.body, frames);
                        }
                    }
                    finally {
                        this.animating--;
                    }
                    break;
                }
                case "dropped":
                    break;
                case "unsupported":
                    throw new Unsupported(`${node.what}: ${node.reason}`);
            }
        }
        return out;
    }

    private addLink(link: Link): Link {
        if (this.continueLink) link.waitsFor = this.continueLink;
        this.links.push(link);
        return link;
    }

    // ---- Values ----

    private lookup(name: string, frames: Frame[]): unknown {
        for (const frame of frames) {
            const context = frame.context;
            if (context && typeof context == "object" && name in context) return (context as Record<string, unknown>)[name];
        }
        return undefined;
    }

    private eval(expr: Expr, frames: Frame[]): unknown {
        switch (expr.k) {
            case "lit":
                return expr.value;
            case "attr":
                return path(this.lookup(expr.name, frames), expr.path);
            case "this":
                return path(frames[0].context, expr.path);
            case "data": {
                const frame = frames.find(f => f.data);
                return frame?.data?.[expr.name];
            }
            case "call": {
                if (expr.fn.startsWith("unsupported:")) throw new Unsupported(`(${expr.fn.substring(12)})`);
                const helper = HELPERS[expr.fn];
                if (!helper) throw new Unsupported(`(${expr.fn}) isn't in the interpreter yet`);
                return helper(this, expr.args.map(a => this.eval(a, frames)));
            }
        }
    }

    private applySetter(setter: Setter, frames: Frame[]) {
        const keys = this.targetPath(setter.target, frames);
        switch (setter.op) {
            case "flag":
                return this.setAt(keys, setter.value);
            case ":=":
                return this.setAt(keys, inline(this.render(setter.text, frames)));
            case "=":
                return this.setAt(keys, this.eval(setter.value, frames));
            case "+=":
            case "-=":
            case "*=":
            case "/=": {
                const amount = toNumber(setter.op, this.eval(setter.value, frames));
                let value = toNumber(setter.op, this.getAt(keys));
                if (setter.op == "+=") value += amount;
                if (setter.op == "-=") value -= amount;
                if (setter.op == "*=") value *= amount;
                if (setter.op == "/=") value /= amount;
                return this.setAt(keys, value);
            }
            case "append":
            case "prepend": {
                const current = this.getAt(keys) || [];
                const list = Array.isArray(current) ? [...current] : [current];
                const value = this.eval(setter.value, frames);
                const items = Array.isArray(value) ? value : [value];
                if (setter.op == "append") list.push(...items);
                else list.unshift(...items);
                return this.setAt(keys, list);
            }
            case "remove": {
                const current = this.getAt(keys);
                if (!Array.isArray(current)) return;
                const value = this.eval(setter.value, frames);
                const index = current.findIndex(item => item === value);
                if (index != -1) this.setAt(keys, current.filter((_, i) => i != index));
                return;
            }
        }
    }

    private targetPath(target: Target, frames: Frame[]): string[] {
        return [target.name, ...target.path.map(segment => typeof segment == "string" ? segment : String(this.eval(segment, frames)))];
    }

    private getAt(keys: string[]): unknown {
        return path(this.attrs[keys[0]], keys.slice(1));
    }

    private setAt(keys: string[], value: unknown) {
        if (keys.length == 1) return this.set(keys[0], value);
        // A copy of each object on the way, so values aren't shared
        const root = structuredClone(this.attrs[keys[0]] ?? {}) as Record<string, unknown>;
        let object = root;
        for (const key of keys.slice(1, -1)) {
            if (!object[key] || typeof object[key] != "object") object[key] = {};
            object = object[key] as Record<string, unknown>;
        }
        object[keys[keys.length - 1]] = value;
        this.set(keys[0], root);
    }

    private set(name: string, value: unknown) {
        this.attrs[name] = value;
    }
}

// Text on one line, as a link's text is shown
const inline = (text: string) => tidy(text).replace(/\s+/g, " ");

function path(value: unknown, keys: string[]): unknown {
    for (const key of keys) {
        if (value === null || value === undefined) return undefined;
        value = (value as Record<string, unknown>)[key];
    }
    return value;
}
