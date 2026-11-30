// The value helpers, as the interpreter runs them: what a target's VM has to provide. They copy
// the runtime's (runtime/src/textProcessor.ts), with Handlebars' options taken off.

export const isBlank = (v: unknown) => v === undefined || v === null || v === false || v === "";

export const isNumeric = (v: unknown) =>
    typeof v === "number" || isBlank(v) || (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v)));

export function toNumber(what: string, v: unknown): number {
    if (!isNumeric(v)) throw new Error(`"${what}" needs numbers, but was given ${JSON.stringify(v)}`);
    return isBlank(v) ? 0 : Number(v);
}

function toText(what: string, v: unknown): string {
    if (isBlank(v)) return "";
    if (typeof v === "object") throw new Error(`"${what}" needs text, but was given ${Array.isArray(v) ? "a list" : "an object"}`);
    return String(v);
}

function toList(what: string, v: unknown): unknown[] {
    if (Array.isArray(v)) return [...v];
    if (isBlank(v)) return [];
    throw new Error(`"${what}" needs a list`);
}

// Handlebars' {{#if}}: false, null, "", 0 and an empty list are false
export const truthy = (v: unknown) => !(!v || (Array.isArray(v) && v.length === 0));

// How Handlebars shows a value
export const show = (v: unknown) => v === undefined || v === null ? "" : String(v);

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export interface HelperHost {
    get(name: string): unknown;
    has(name: string): boolean;
    seen(name: string): boolean;
    visits(name: string): number;
    lastVisited(name: string): number;
    section(): string;
    random(): number;
    passages(): string[];
    sections(): string[];
}

type Helper = (host: HelperHost, args: unknown[]) => unknown;

const two = (name: string, fn: (a: number, b: number) => number): Helper => (_, args) => {
    if (args.length !== 2) throw new Error(`"${name}" needs two values, but was given ${args.length}`);
    return fn(toNumber(name, args[0]), toNumber(name, args[1]));
};

// A helper that shows the attribute of the same name when it's given no values, as the
// runtime's do
const orAttribute = (name: string, fn: Helper): Helper => (host, args) =>
    args.length === 0 && host.has(name) ? host.get(name) : fn(host, args);

const rounding = (name: string, fn: (n: number) => number, places: boolean): Helper => orAttribute(name, (_, args) => {
    const n = toNumber(name, args[0]);
    if (!places || args.length === 1) return fn(n);
    const scale = 10 ** toNumber(name, args[1]);
    return fn(Number((n * scale).toPrecision(15))) / scale;
});

const extreme = (name: string, fn: (...n: number[]) => number): Helper => orAttribute(name, (_, args) => {
    const values = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
    if (!values.length) throw new Error(`"${name}" needs at least one value`);
    return fn(...values.map(v => toNumber(name, v)));
});

const text = (name: string, fn: (s: string) => string): Helper => orAttribute(name, (_, args) => fn(toText(name, args[0])));

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.substring(1);

export const HELPERS: Record<string, Helper> = {
    and: (_, a) => a.every(Boolean),
    or: (_, a) => a.some(Boolean),
    not: (_, [v]) => !v,
    // eslint-disable-next-line eqeqeq
    eq: (_, [a, b]) => a == b,
    // eslint-disable-next-line eqeqeq
    ne: (_, [a, b]) => a != b,
    gt: (_, [a, b]) => (a as number) > (b as number),
    lt: (_, [a, b]) => (a as number) < (b as number),
    gte: (_, [a, b]) => (a as number) >= (b as number),
    lte: (_, [a, b]) => (a as number) <= (b as number),
    add: (_, args) => {
        if (args.length !== 2) throw new Error(`"add" needs two values, but was given ${args.length}`);
        const [a, b] = args;
        if (isNumeric(a) && isNumeric(b)) return toNumber("add", a) + toNumber("add", b);
        return toText("add", a) + toText("add", b);
    },
    sub: two("sub", (a, b) => a - b),
    mul: two("mul", (a, b) => a * b),
    div: two("div", (a, b) => {
        if (b === 0) throw new Error("division by zero");
        return a / b;
    }),
    mod: two("mod", (a, b) => {
        if (b === 0) throw new Error("division by zero");
        return a % b;
    }),
    round: rounding("round", Math.round, true),
    floor: rounding("floor", Math.floor, false),
    ceil: rounding("ceil", Math.ceil, false),
    abs: rounding("abs", Math.abs, false),
    min: extreme("min", Math.min),
    max: extreme("max", Math.max),
    upper: text("upper", s => s.toUpperCase()),
    lower: text("lower", s => s.toLowerCase()),
    capitalise: text("capitalise", capitalise),
    capitalize: text("capitalize", capitalise),
    cond: orAttribute("cond", (_, [test, a, b]) => test ? a : b),
    __contains: (_, [container, value]) => {
        if (Array.isArray(container)) return container.some(item => item === value);
        if (isBlank(container)) return false;
        if (typeof container === "object") return Object.prototype.hasOwnProperty.call(container, String(value));
        return String(container).includes(toText("contains", value));
    },
    contains: (host, [listOrName, value]) => {
        const list = typeof listOrName === "string" ? host.get(listOrName) : listOrName;
        return Array.isArray(list) && list.some(item => item === value);
    },
    array: (_, args) => [...args],
    __object: (_, args) => {
        const result: Record<string, unknown> = {};
        for (let i = 0; i < args.length; i += 2) result[String(args[i])] = args[i + 1];
        return result;
    },
    lookup: (_, [container, key]) => container == null ? undefined : (container as Record<string, unknown>)[String(key)],
    length: (host, args) => {
        if (args.length < 1) return 0;
        const value = typeof args[0] === "string" ? host.get(args[0]) : args[0];
        if (Array.isArray(value)) return value.length;
        if (value && typeof value === "object") return Object.keys(value).length;
        return 0;
    },
    sort: orAttribute("sort", (_, [list]) => toList("sort", list).sort((a, b) => {
        const aNum = typeof a === "number", bNum = typeof b === "number";
        if (aNum && bNum) return (a as number) - (b as number);
        if (aNum !== bNum) return aNum ? -1 : 1;
        return collator.compare(toText("sort", a), toText("sort", b));
    })),
    shuffle: orAttribute("shuffle", (host, [list]) => {
        const items = toList("shuffle", list);
        for (let i = items.length - 1; i > 0; i--) {
            const j = Math.floor(host.random() * (i + 1));
            [items[i], items[j]] = [items[j], items[i]];
        }
        return items;
    }),
    slice: orAttribute("slice", (_, [container, start, end]) => {
        const from = Math.trunc(toNumber("slice", start)), to = end === undefined ? undefined : Math.trunc(toNumber("slice", end));
        return typeof container === "string" ? container.slice(from, to) : toList("slice", container).slice(from, to);
    }),
    first: orAttribute("first", (_, [list]) => toList("first", list)[0] ?? ""),
    last: orAttribute("last", (_, [list]) => toList("last", list).slice(-1)[0] ?? ""),
    indexof: orAttribute("indexof", (_, [container, value]) =>
        typeof container === "string" ? container.indexOf(toText("indexof", value)) : toList("indexof", container).indexOf(value)),
    join: orAttribute("join", (_, [list, separator, lastSeparator]) => {
        const items = toList("join", list).map(item => toText("join", item));
        const sep = separator === undefined ? ", " : toText("join", separator);
        if (lastSeparator === undefined || items.length < 2) return items.join(sep);
        return items.slice(0, -1).join(sep) + toText("join", lastSeparator) + items[items.length - 1];
    }),
    seen: (host, [name]) => host.seen(String(name)),
    visits: (host, [name]) => host.visits(String(name)),
    lastvisited: (host, [name]) => host.lastVisited(String(name)),
    get: (host, [name]) => host.get(String(name)),
    at: (host, [section]) => Array.isArray(section) ? section.includes(host.section()) : host.section() === section,
    // {{random}} picks one item from a list
    random: (host, [items]) => {
        const list = toList("random", items).map(String);
        return list[Math.floor(host.random() * list.length)];
    },
    passages: host => host.passages(),
    sections: host => host.sections(),
};
