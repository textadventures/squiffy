# Squiffy on other platforms

A prototype branch for compiling Squiffy stories for platforms other than the web: retro computers, ebooks, print, game engines. Blue-sky for now. It grows out of [#667](https://github.com/textadventures/squiffy/issues/667) (Squiffy as the dialogue engine in another game engine), and Quest Viva 7 is planning the same for its new language ([qv7](https://github.com/textadventures/quest/tree/qv7)).

## Everything rests on #667

To output a story for any other platform, you first need what #667 describes: the story as data with no page attached. Today a compiled story is Handlebars text plus JavaScript strings, and only a browser (or jsdom) can run it. If the compiler instead output an **intermediate form** (sections, passages, links, setters, conditions and expressions as data, not as code), then:

- the no-DOM runtime in #667 would be one interpreter of it,
- each other platform would be another interpreter or code generator,
- and `--check` could tell an author whether their story works on a given platform.

Squiffy features fall into roughly three groups by how far they travel:

| Group | Features | Where it can go |
|---|---|---|
| 0 | Sections, passages, links, Markdown text | Anywhere, even paper |
| 1 | Attributes, `{{#if}}`, setters, infix expressions, random | Anywhere with a small VM; static formats only by expanding every state (see below) |
| 2 | Arbitrary JS, `@ui`, CSS, animate, panels, sound | Web only, though some of it has equivalents elsewhere (see the Z-machine's animations below) |

Most real stories are probably mostly groups 0 and 1, plus some JS; worth measuring on real stories. A checker could report "this story is portable except for the JS in these 3 sections."

If Quest Viva 7's language compiles to several platforms, Squiffy's intermediate form could perhaps be a subset of it, or lower into it, so both tools share the backends.

## Retro computers: target the Z-machine

Infocom's Z-machine was designed precisely so one story file could run on every home computer, and interpreters exist for nearly everything: the C64 and other Commodores (Ozmoo), Apple II, Amiga, Atari, MS-DOS, Spectrum Next, Palm, plus modern ones (Parchment in the browser, Lectrote, Frotz). So "compile your Squiffy story to a `.z5`" is one backend, and the story runs on a real C64 or in VICE.

How Squiffy would map onto it:

- **Choices:** print a numbered list and read a keypress with `read_char`. No parser needed.
- **Attributes:** global variables. Numbers are 16-bit, and string attributes would need some care.
- **Text input** (`<input data-attribute=...>`): line input with `read`.
- **Markdown:** bold and italic map to `set_text_style`. Headings, lists and links become plain text conventions.
- **Save and restore:** built into the machine.
- **Size:** 128–512K is plenty for text, especially with Z-machine string compression.

The backend could write story files directly, or emit Inform 6 source and let the Inform compiler do the work (less effort, but a dependency). Glulx is the bigger sibling if a story outgrows the Z-machine, though fewer retro machines run it. A bespoke 6502 bytecode VM would be more fun to write but much less useful than reusing that ecosystem.

### Animations and transitions

The Z-machine has a few low-level features that cover most of what Squiffy's animations do:

1. **Timed input.** From version 4, `read_char` can call a routine every N tenths of a second while it waits for a key, and that routine can print. So you get a game loop: print a bit, wait, print more, and a keypress can interrupt.
2. **The upper window.** A fixed-width area where you can place the cursor anywhere and redraw text in place. It's the only part of the screen where you can change text after it's printed. The lower window just scrolls.
3. **Text styles and colours:** reverse video, bold, italic, fixed-pitch, and from version 5, colours.
4. **`erase_window`** to clear the screen, and **`sound_effect`**, which at least gives high and low beeps everywhere.

| Squiffy | Z-machine version |
|---|---|
| `{{#animate "typewriter"}}` | Timed input printing one character per tick. The most natural of all: slow text on a C64 feels like a 300-baud terminal. A keypress skips to the end. |
| `{{#animate "toast"}}` (word by word) | The same, one word per tick |
| `{{#animate "continue"}}` | Free: show the text and wait for a key with `read_char`. Its `pulse` style could blink in reverse video in the upper window. |
| `fadeIn` | No transparency, but on colour machines, print in dark grey, then reprint it in the upper window in mid grey, then white. On monochrome machines it just appears. |
| `@transition fade` / `dissolve` | The same grey ramp, or reveal it line by line |
| `slide-up` / `slide-down` | Print line by line on a timer, which looks like text scrolling in. `slide-up` is almost free from the lower window; `slide-down` would be a curtain drawn in the upper window. |
| `slide-left` / `slide-right` | Possible in the upper window by redrawing each line one column further along each tick. The game would have to wrap the text itself, but it's doable. |
| `flicker` / `pulse` | Toggle reverse video, or blank the text and draw it again, a few times |
| `rumble` / `shudder` | Redraw the upper window one column to each side, a few times, with a low beep: a proper 8-bit earthquake |
| `@leave` + `@clear` | Play the effect in reverse (wipe the lines away one by one), then `erase_window` |
| `zoom` / `blur` | No real equivalent. They'd fall back to a fade or to instant. |

Two principles:

- **Every effect needs a fallback ladder.** Squiffy already has one in spirit: under reduced motion, transitions become plain fades, and `--play` treats time as virtual. On the Z-machine the bottom of the ladder is "print it instantly." Header flags let the game check at startup whether the interpreter supports timed input and colours, so one story file could animate on a capable interpreter and degrade cleanly on a basic one.
- **The upper window is where effects happen.** Anything that redraws text in place has to happen there. An animated passage would be drawn in the upper window first, then printed into the lower window once it's settled, so it ends up in the scrollback as usual.

Caveats: support for timed input and colour differs between interpreters, especially retro ones (which of Ozmoo's builds have it needs checking). Arbitrary CSS and custom `@keyframes` transitions can't come along; they'd fall back like everything else, unless a target-specific way of naming an effect existed.

And retro machines have their own effects that the web doesn't, such as flashing the border, pulsing the colours or beeping. A target could add a few of its own, with the same fallback rule.

## Ebooks and paper: expanding every state

A static format like EPUB can't hold state, so the only way there is to "unroll" the story: every (section, state) pair becomes a page, and links become page jumps. The catch is combinatorial explosion, since each independent attribute multiplies the page count. It works for stories that are mostly group 0 with a few small counters.

`--play`'s jsdom engine could explore every reachable state, merge states whose text is identical, and either produce the book or report "this story has 40,000 distinct states, sorry."

The catchier output might be a **printed gamebook PDF**: shuffled numbered paragraphs, and simple conditions put into the text, as in Fighting Fantasy books ("If you have the key, turn to 214, otherwise turn to 87"), instead of expanded into extra pages. EPUB would be the same pipeline with hyperlinks, so Kobo and Kindle come almost free.

## Other ideas

- **Gemini protocol / Gopher:** link-based text, so Squiffy fits naturally, with a small server holding the state.
- **Playdate:** turn the crank to pick a choice. It runs Lua, so a code generator or a Lua interpreter of the intermediate form.
- **Terminal, BBS door, telnet:** nearly free once the no-DOM runtime exists, since `--interactive` is most of it already.
- **Game engines (Godot, Unity):** #667's own target, using the same intermediate form.

## Where to start

The intermediate form and the no-DOM runtime come first in the long run, but they don't have to be designed before a Z-machine prototype exists. A prototype would probably design them better, by finding out what a non-web target actually needs.

The compiler's output is already close to something a prototype can read. Each section's `text` is Markdown with Handlebars, and links are already helpers in it (`{{passage "espresso machine"}}`, `{{section "Monday"}}`), so:

- `Handlebars.parse()` gives an AST of the text, its helpers and its `{{#if}}` / `{{#each}}` blocks,
- `marked`'s lexer gives the Markdown's structure,
- infix expressions are already rewritten into helper calls by `compiler/src/infix-expressions.ts`,
- and the section and passage properties (`clear`, `transition`, `attributes` for setters, `jsIndex`) are plain JSON.

So the plan for this branch:

1. **Lowering.** A tool that reads a `CompileSuccess` and lowers each section and passage into a small intermediate form: a list of text runs (with styles), links, conditionals, setters and expressions, rejecting what it can't lower (JS, unknown helpers) with a reason. That rejection list is the portability check.
2. **Text interpreter.** An interpreter of that form in plain TypeScript with no DOM, compared against `--play` on the examples and the corpus. Where they differ, the form is missing something. This is the seed of #667's runtime.
3. **Z-machine backend.** Emit Inform 6 source from the form (quickest), compile it, and play `coffeeshop` in Frotz, then in VICE with Ozmoo. Group 0 stories first, then attributes and conditions, then typewriter and `continue`.
4. **What we learned.** Use what broke to design the real intermediate form, which the compiler would then output itself, and which #667 and Quest Viva 7 could share.

Open questions:

- How to represent text: Markdown and HTML as they are, or structured runs with styles. A Z-machine wants runs; a web runtime wants HTML. The form probably needs runs, with the web runtime rendering them. (Step 1 keeps Markdown in its text nodes for now: see below.)
- What `{{#each}}` over objects, string attributes and string operations look like on a 16-bit machine.
- Whether the form is something Quest Viva 7's language could express, or vice versa.

## Step 1: lowering, and the portability check

`src/ir.ts` is a first draft of the intermediate form, and `src/lower.ts` lowers the compiler's output into it. `src/report.ts` puts each section and passage in a group and lists what's in the way.

```bash
# The report for a story folder or .squiffy file (or several)
npx tsx prototypes/other-platforms/src/cli.ts examples/coffeeshop examples/gameshow

# The intermediate form, as JSON
npx tsx prototypes/other-platforms/src/cli.ts examples/coffeeshop --json

# Totals over a folder of Squiffy 5 .squiffy files, converted to Squiffy 7's syntax first
npx tsx prototypes/other-platforms/src/corpus.ts <folder>
```

It needs the compiler and the CLI built (it uses `cli/dist/file-packager.js` to compile a story as the CLI does), and imports the compiler's helper list and the runtime's setter parser from their source.

### What the form has

- **Expressions**: literals, attributes with paths (`hero.hp`), `this` and `@index` inside `{{#each}}`, and calls to helpers that only work out a value (`add`, `gt`, `and`, `cond`, `random`, `lookup`, `__object`...).
- **Setters**: `=`, `+=` and the rest, `:=` (text), flags, and `{{append}}`/`{{prepend}}`/`{{remove}}`, with a target path that can have worked-out indexes (`inventory[i].name`). Both Squiffy 7's rules (with a `squiffy.json`) and Squiffy 6's.
- **Text nodes**: Markdown text, `show`, links (to a section or passage, with setters), `if`/`else if`/`else` chains, `each`, `with`, `once`, `set`, `clear`, `goto`, `embed` (with parameters and wrapped `content`), `restart`, `style` (a CSS class, which may be a built-in effect such as `shudder`), `input` (line input, from `<input data-attribute>`), `animate`.
- **Left out** (`dropped`): things a target can lose and still tell the story: sounds, music, CSS classes, images, panels, `{{live}}`'s updating (it shows the value as it is), and HTML other than simple tags (`<b>`, `<i>`, `<br>`, `<p>`, headings), which become Markdown.
- **Can't be lowered** (`unsupported`): JavaScript, `{{#label}}`/`{{#replace}}`, `{{#every}}`, `{{rotate}}`/`{{sequence}}`, `{{saves}}`, `{{settings}}`, setters with `{{...}}` in them, and helpers from a story's own JavaScript.

### Results

**The examples.** `coffeeshop` lowers completely (group 1): it loses its CSS classes, its panel and two `shudder` effects. `gameshow`, which shows off as much as it can, has 8 of its 40 sections and passages in group 2: two `{{#every}}` timers, `{{#label}}`/`{{#replace}}` (a countdown clock and a rotating answer), `{{saves}}`, `{{settings}}`, one section's JavaScript, a `{{live}}` that shows a passage, and a link whose setters have `{{...}}` in them.

**11,510 real Squiffy 5 stories** (the distinct ones with 15 lines or more from the retired online editor, converted to Squiffy 7's syntax, with Squiffy 6's setter rules):

| | Stories | Sections and passages |
|---|---|---|
| Group 0: text and links | 8,468 (73.6%) | 213,418 (77.3%) |
| Group 1: attributes and conditions too | 1,232 (10.7%) | 47,896 (17.3%) |
| Group 2: something the form can't express | 1,810 (15.7%) | 14,936 (5.4%) |

So **84% of real stories lower completely**, and three quarters need no VM at all: they could become a gamebook or an EPUB with no expanding of states.

What puts stories in group 2:

| Problem | Stories | Stories with only this problem |
|---|---|---|
| JavaScript | 1,419 | 1,137 |
| `{{rotate}}` | 317 | 121 |
| `{{#label}}` / `{{#replace}}` | about 300 | 14 |
| `{{sequence}}` | 199 | 68 |
| everything else | 25 | 3 |

So JavaScript is nearly the whole of it. Of the 1,419 stories with JavaScript, **518 use only simple JavaScript**: `squiffy.set()`, `squiffy.get()`, `squiffy.story.go()`, variables, `if`, and `Math.random()`/`Math.floor()`. A JavaScript parser (acorn) could lower that subset into setters, conditions and gotos, which would bring most of those stories into group 1. The rest use the DOM, jQuery, timers or more of the API.

`{{rotate}}` and `{{sequence}}` (links that change their own text, a choice the player cycles through) would fit a numbered-choice target well, and would bring about 190 more stories in.

What's most often left out: images (13.5% of stories), links to web pages (3.9%), and then presentational HTML (`<center>`, `<div>`, `<font>`, `<span>`, tables), with `<input>`/`<textarea>`/`<button>` used by JavaScript in about 2%.

### What step 1 found about the form

- **Lowering the compiler's output works.** No compiler changes were needed: Handlebars' parser, the compiler's infix rewriting and the runtime's setter parser do it.
- **Text is still Markdown.** Each text node is a Markdown fragment between two Handlebars nodes, so Markdown can be split across them (`**{{name}}**` is three nodes). A target either evaluates a section's text and then parses the Markdown, as the runtime does, or the form needs styled runs, worked out at compile time with placeholders for the dynamic parts. A Z-machine wants the second; it's the next decision.
- **Some helpers aren't values.** `{{rotate}}` and `{{sequence}}` looked like value helpers but are links with state; `{{restart}}`, `{{saves}}` and `{{settings}}` are links too. The form will want a general "link that does something" node.
- **Squiffy 6's setter rules are loose.** Anything after `@set` that isn't an assignment sets a flag named by the whole text, so a sentence written after `@set` by mistake is a flag called "you find a lamp". The form copies that, as the runtime does.
