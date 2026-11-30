// The portability check: which group each section and passage is in (see ../README.md), and
// what's in the way.
//   0: text and links
//   1: attributes, conditions, setters, input: needs a small VM, or expanding every state
//   2: something the form can't express yet

import type { Expr, Node, Passage, Setter, Story } from "./ir.js";

export type Group = 0 | 1 | 2;

export interface Problem {
    kind: "unsupported" | "dropped";
    what: string;
    reason?: string;
    source: string;
}

export interface PassageReport {
    name: string;
    group: Group;
    problems: Problem[];
}

export interface StoryReport {
    group: Group;
    sections: PassageReport[];
    story: Problem[];
    counts: Record<Group, number>;
    unsupported: Record<string, number>;
    dropped: Record<string, number>;
}

class Walker {
    group: Group = 0;
    problems: Problem[] = [];

    uses(group: Group) {
        if (group > this.group) this.group = group;
    }

    nodes(nodes: Node[]) {
        for (const node of nodes) this.node(node);
    }

    node(node: Node) {
        switch (node.k) {
            case "format":
                return this.nodes(node.body);
            case "text":
            case "para":
            case "item":
            case "break":
            case "clear":
            case "content":
                return;
            case "embed":
                Object.values(node.params).forEach(e => this.expr(e));
                return this.nodes(node.content);
            case "restart":
                return this.nodes(node.text);
            case "image":
                this.problems.push({ kind: "dropped", what: "an image", source: node.src });
                return;
            case "style":
                this.problems.push({ kind: "dropped", what: `a style (${node.classes.join(" ")}): its text is kept`, source: node.classes.join(" ") });
                return this.nodes(node.body);
            case "show":
                this.uses(1);
                return this.expr(node.expr);
            case "link":
                this.nodes(node.text);
                return node.set.forEach(s => this.setter(s));
            case "if":
                this.uses(1);
                for (const branch of node.branches) {
                    this.expr(branch.test);
                    this.nodes(branch.body);
                }
                return this.nodes(node.else);
            case "each":
            case "with":
                this.uses(1);
                this.expr(node.k == "each" ? node.over : node.value);
                this.nodes(node.body);
                return this.nodes(node.else);
            case "once":
                this.uses(1);
                this.nodes(node.body);
                return this.nodes(node.else);
            case "set":
                return this.setter(node.setter);
            case "goto":
                if (node.after) this.expr(node.after);
                return;
            case "input":
                return this.uses(1);
            case "animate":
                Object.values(node.params).forEach(e => this.expr(e));
                return this.nodes(node.body);
            case "dropped":
                this.problems.push({ kind: "dropped", what: node.what, source: node.source });
                return;
            case "unsupported":
                this.uses(2);
                this.problems.push({ kind: "unsupported", what: node.what, reason: node.reason, source: node.source });
                return;
        }
    }

    setter(setter: Setter) {
        this.uses(1);
        for (const segment of setter.target.path) {
            if (typeof segment != "string") this.expr(segment);
        }
        if (setter.op == ":=") this.nodes(setter.text);
        else if (setter.op != "flag") this.expr(setter.value);
    }

    expr(expr: Expr) {
        if (expr.k == "attr" || expr.k == "this" || expr.k == "data") this.uses(1);
        if (expr.k != "call") return;
        if (expr.fn.startsWith("unsupported:")) {
            this.uses(2);
            const name = expr.fn.substring("unsupported:".length);
            const source = expr.args[0]?.k == "lit" ? String(expr.args[0].value) : name;
            this.problems.push({ kind: "unsupported", what: `(${name})`, reason: "a helper the form can't work out", source });
            return;
        }
        // Even (random "a" "b") needs a VM
        this.uses(1);
        expr.args.forEach(a => this.expr(a));
    }

    passage(p: Passage) {
        this.nodes(p.text);
        p.setters.forEach(s => this.setter(s));
        this.nodes(p.notes);
    }
}

function passageReport(name: string, p: Passage): PassageReport {
    const walker = new Walker();
    walker.passage(p);
    return { name, group: walker.group, problems: walker.problems };
}

export function report(story: Story): StoryReport {
    const sections: PassageReport[] = [];
    for (const section of story.sections) {
        const sectionName = section.name || "(master section)";
        sections.push(passageReport(sectionName, section));
        for (const passage of section.passages) {
            sections.push(passageReport(`${sectionName} / ${passage.name}`, passage));
        }
    }
    const storyWalker = new Walker();
    storyWalker.nodes(story.notes);

    const counts: Record<Group, number> = { 0: 0, 1: 0, 2: 0 };
    const unsupported: Record<string, number> = {};
    const dropped: Record<string, number> = {};
    for (const s of [...sections, { group: storyWalker.group, problems: storyWalker.problems }]) {
        if ("name" in s) counts[s.group]++;
        for (const p of s.problems) {
            const key = p.kind == "unsupported" ? `${p.what}: ${p.reason}` : p.what;
            const tally = p.kind == "unsupported" ? unsupported : dropped;
            tally[key] = (tally[key] ?? 0) + 1;
        }
    }
    const group = Math.max(storyWalker.group, ...sections.map(s => s.group)) as Group;
    return { group, sections, story: storyWalker.problems, counts, unsupported, dropped };
}

export function formatReport(title: string, r: StoryReport): string {
    const lines = [`${title}: group ${r.group}`];
    lines.push(`  sections and passages: ${r.counts[0]} in group 0, ${r.counts[1]} in group 1, ${r.counts[2]} in group 2`);
    const tally = (label: string, t: Record<string, number>) => {
        const entries = Object.entries(t).sort((a, b) => b[1] - a[1]);
        if (!entries.length) return;
        lines.push(`  ${label}:`);
        for (const [key, n] of entries) lines.push(`    ${n} × ${key}`);
    };
    tally("can't be lowered", r.unsupported);
    tally("left out", r.dropped);
    const blocked = r.sections.filter(s => s.group == 2);
    if (blocked.length) {
        lines.push("  in group 2:");
        for (const s of blocked) {
            const first = s.problems.find(p => p.kind == "unsupported")!;
            lines.push(`    ${s.name}: ${first.what} (${first.reason}): ${first.source}`);
        }
    }
    return lines.join("\n");
}
