// A rough intermediate form for a Squiffy story: what the compiler's output means, as data, with
// no Handlebars, JavaScript or HTML left in it. Lowered from a CompileSuccess by lower.ts. A
// first draft, to find out what non-web targets need: see ../README.md.

// A value: what {{#if}} tests, {{= }} shows and a setter's right-hand side works out
export type Expr =
    | { k: "lit"; value: string | number | boolean | null }
    // An attribute, and a path into it: hero.hp is { name: "hero", path: ["hp"] }
    | { k: "attr"; name: string; path: string[] }
    // Inside {{#each}}: this (the item), this.name, and @index, @key, @first, @last
    | { k: "this"; path: string[] }
    | { k: "data"; name: string }
    // A helper used as a function: (add gold 5), (gt score 100), (random "a" "b")
    | { k: "call"; fn: string; args: Expr[] };

// Where a setter writes: hero.hp, or inventory[i].name with an index worked out when it runs
export interface Target {
    name: string;
    path: (string | Expr)[];
}

export type Setter =
    | { op: "=" | "+=" | "-=" | "*=" | "/="; target: Target; value: Expr }
    // name := text with {{...}} in it
    | { op: ":="; target: Target; text: Node[] }
    // has_key, not has_key
    | { op: "flag"; target: Target; value: boolean }
    // {{append}}, {{prepend}}, {{remove}}: lists
    | { op: "append" | "prepend" | "remove"; target: Target; value: Expr };

// A piece of a section or passage's text
export type Node =
    // Markdown, with any HTML in it already taken out
    | { k: "text"; markdown: string }
    | { k: "show"; expr: Expr }
    // A line break (<br>), which in Markdown could change what the next line means
    | { k: "break" }
    // <img>: a target shows it if it can, or its description
    | { k: "image"; src: string; alt?: string }
    | { k: "link"; to: "section" | "passage"; target: string; text: Node[]; set: Setter[] }
    | { k: "if"; branches: { test: Expr; body: Node[] }[]; else: Node[] }
    | { k: "each"; over: Expr; body: Node[]; else: Node[] }
    | { k: "with"; value: Expr; body: Node[]; else: Node[] }
    // {{#once}} / {{#firsttime}}: the key is its name, or where it is
    | { k: "once"; key: string; body: Node[]; else: Node[] }
    | { k: "set"; setter: Setter }
    | { k: "clear" }
    | { k: "goto"; target: string; after?: Expr }
    // {{embed "name" who="Ann"}}: another section or passage's text, here, with parameters it
    // reads as attributes, and the text it wraps ({{#embed}}...{{/embed}}), which it shows with
    // {{content}}
    | { k: "embed"; target: string; params: Record<string, Expr>; content: Node[] }
    | { k: "content" }
    // {{restart}}: a link that starts the story again
    | { k: "restart"; text: Node[] }
    // {{#style "shudder"}}: text with a CSS class, which may be a built-in effect such as shudder,
    // flicker or sway. A target shows the text, and plays the effect if it can.
    | { k: "style"; classes: string[]; body: Node[] }
    // <input data-attribute="name">: line input. With data-section or data-passage, pressing
    // Enter in it goes there, as a link does.
    | { k: "input"; attribute: string; placeholder?: string; to?: { section: string } | { passage: string } }
    // {{#animate}}: a target plays it if it can, or shows the text as it is
    | { k: "animate"; name: string; params: Record<string, Expr>; body: Node[] }
    // Something a target can leave out and still tell the story, such as a sound or a CSS class
    | { k: "dropped"; what: string; source: string }
    // Something this form can't express yet, so the story can't run without it
    | { k: "unsupported"; what: string; reason: string; source: string };

export interface Passage {
    name: string;
    text: Node[];
    // @set lines, run before the text
    setters: Setter[];
    clear: boolean;
    repeat: boolean;
    transition?: { name: string; time?: number };
    leave?: { name: string; time?: number };
    // Problems that aren't in the text, such as JavaScript or sounds
    notes: Node[];
}

export interface Section extends Passage {
    passages: Passage[];
    // How many passages count towards @last: those that aren't @1, @last and the like
    passageCount: number;
}

export interface Story {
    start: string;
    sections: Section[];
    // Problems with the story as a whole, such as @ui JavaScript or panels
    notes: Node[];
}
