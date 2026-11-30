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

- How to represent text: Markdown and HTML as they are, or structured runs with styles. A Z-machine wants runs; a web runtime wants HTML. (Step 3 settled this for now: styled runs, rendered at compile time. See below.)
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
- **Text nodes**: styled text, paragraph and line breaks, list items (since step 3: see below), `show`, `format` (a dynamic part in styled text), images, links (to a section or passage, with setters), `if`/`else if`/`else` chains, `each`, `with`, `once`, `set`, `clear`, `goto`, `embed` (with parameters and wrapped `content`), `restart`, `style` (a CSS class, which may be a built-in effect such as `shudder`), `input` (line input, from `<input data-attribute>`), `animate`.
- **Left out** (`dropped`): things a target can lose and still tell the story: sounds, music, CSS classes, panels, `<style>` and `<script>`, `{{live}}`'s updating (it shows the value as it is), links to web pages, buttons, and HTML elements with no meaning in text (`<div>`, `<span>`, `<font>`...), whose text is kept.
- **Can't be lowered** (`unsupported`): JavaScript, `{{#label}}`/`{{#replace}}`, `{{#every}}`, `{{rotate}}`/`{{sequence}}`, `{{saves}}`, `{{settings}}`, setters with `{{...}}` in them, helpers from a story's own JavaScript, and a link or setter inside an HTML tag's attributes.

### Results

**The examples.** `coffeeshop` lowers completely (group 1): it loses its CSS classes, its panel and two `shudder` effects. `gameshow`, which shows off as much as it can, has 8 of its 40 sections and passages in group 2: two `{{#every}}` timers, `{{#label}}`/`{{#replace}}` (a countdown clock and a rotating answer), `{{saves}}`, `{{settings}}`, one section's JavaScript, a `{{live}}` that shows a passage, and a link whose setters have `{{...}}` in them.

**11,510 real Squiffy 5 stories** (the distinct ones with 15 lines or more from the retired online editor, converted to Squiffy 7's syntax, with Squiffy 6's setter rules), as lowered after step 3:

| | Stories | Sections and passages |
|---|---|---|
| Group 0: text and links | 8,427 (73.2%) | 212,830 (77.0%) |
| Group 1: attributes and conditions too | 1,225 (10.6%) | 48,332 (17.5%) |
| Group 2: something the form can't express | 1,858 (16.1%) | 15,088 (5.5%) |

So **84% of real stories lower completely**, and three quarters need no VM at all: they could become a gamebook or an EPUB with no expanding of states.

What puts stories in group 2:

| Problem | Stories | Stories with only this problem |
|---|---|---|
| JavaScript | 1,419 | 1,099 |
| `{{rotate}}` | 317 | 120 |
| `{{#label}}` / `{{#replace}}` | about 300 | 14 |
| `{{sequence}}` | 198 | 68 |
| A link or setter inside an HTML tag | 98 | 49 |
| everything else | 23 | 1 |

So JavaScript is nearly the whole of it. Of the 1,419 stories with JavaScript, **518 use only simple JavaScript**: `squiffy.set()`, `squiffy.get()`, `squiffy.story.go()`, variables, `if`, and `Math.random()`/`Math.floor()`. A JavaScript parser (acorn) could lower that subset into setters, conditions and gotos, which would bring most of those stories into group 1. The rest use the DOM, jQuery, timers or more of the API.

`{{rotate}}` and `{{sequence}}` (links that change their own text, a choice the player cycles through) would fit a numbered-choice target well, and would bring about 190 more stories in.

What's most often left out: images (13.5% of stories), links to web pages (3.9%), and then presentational HTML (`<center>`, `<div>`, `<font>`, `<span>`, tables), with `<input>`/`<textarea>`/`<button>` used by JavaScript in about 2%.

### What step 1 found about the form

- **Lowering the compiler's output works.** No compiler changes were needed: Handlebars' parser, the compiler's infix rewriting and the runtime's setter parser do it.
- **Text was still Markdown.** Each text node was a Markdown fragment between two Handlebars nodes, so Markdown could be split across them (`**{{name}}**` was three nodes). Step 3 replaced that with styled runs, rendered at compile time.
- **Some helpers aren't values.** `{{rotate}}` and `{{sequence}}` looked like value helpers but are links with state; `{{restart}}`, `{{saves}}` and `{{settings}}` are links too. The form will want a general "link that does something" node.
- **Squiffy 6's setter rules are loose.** Anything after `@set` that isn't an assignment sets a flag named by the whole text, so a sentence written after `@set` by mistake is a flag called "you find a lamp". The form copies that, as the runtime does.

## Step 2: a text interpreter, checked against the runtime

`src/interpreter.ts` plays the intermediate form with no DOM, and `src/values.ts` has the value helpers it runs (`add`, `gt`, `join`, `shuffle`...): together, what a target's VM has to do. It follows the runtime's rules for going to a section (the master section first, `previous`, `turns`, visits), showing a passage (the master and section `[]` passages, `[@after]`, `@1`/`@last`), clicking links (one click for a passage link unless `@repeat`, a link with a missing target doing nothing, links waiting behind an `{{#animate "continue"}}`), `{{goto}}`, `{{clear}}`, `{{#once}}`, `{{embed}}` with parameters and `{{content}}`, and text boxes keeping their text when the player leaves the section. It shows the text as plain text, as `--play` prints it.

`src/compare.ts` plays a story in the real runtime (jsdom, with `--play`'s `StoryPlayer`) and in the interpreter side by side, with the same seed, clicking the same random links, and reports the first step where the sections and passages shown, the text, the attributes or the choices differ:

```bash
npx tsx prototypes/other-platforms/src/compare.ts examples/coffeeshop examples/gameshow --runs 10

# The same over a folder of Squiffy 5 stories (those in groups 0 and 1), with totals
npx tsx prototypes/other-platforms/src/compare-corpus.ts <folder> <scratch folder> --limit 1000 --runs 2 [--examples n]
```

### Results (before step 3)

**The examples.** `coffeeshop` plays the same as the runtime on every path tried, to each of its endings (10 seeds, 14 to 18 steps each): the same text, attributes and choices, including its text box and its `{{#each}}` over an object. `gameshow` is the same until the wheel spins at step 4, where it reaches an `{{#every}}` timer and stops, as that's in group 2. Its `@set tonight = (slice (shuffle wheel) 0 rounds_tonight)` comes out the same on both sides, so the interpreter's random numbers match the runtime's when it's given the same seed.

**1,000 real Squiffy 5 stories** from groups 0 and 1, 2 random runs of up to 40 links each, 27,154 steps compared:

| | Stories |
|---|---|
| Played the same on every run | 906 (90.6%) |
| Text different | 90 |
| Choices different | 2 |
| Sections or passages different | 2 |

There were no differences in attributes at all, and no errors.

What was left was nearly all HTML and Markdown together, which step 3 deals with:

- **Markdown inside HTML.** Markdown isn't read inside an HTML block, so `<b>` or `<center>` around paragraphs, or `<i>` across lines, comes out differently when the tags are turned into Markdown first. The same goes for Markdown split by Handlebars (`**{{name}}**`), and `*` and `_` that the author didn't mean as Markdown.
- **Broken HTML**, such as a `style` attribute with no closing quote, which the browser shows as text.
- **Lists** written with `*` and `-` mixed, which `marked` reads differently from inside the runtime's HTML.

Two stories show a different passage after a click, in a section with passages named with numbers ("2", "5"), which isn't explained yet.

### What step 2 found

- **The form is enough to play most stories.** 9 in 10 of the stories it can lower play exactly as they do in the browser, with nothing but the form and about 800 lines of interpreter, helpers and text rendering.
- **Text should be rendered at compile time.** Rendering Markdown and HTML together, as the runtime does (`marked`, then the HTML), with a placeholder for each dynamic part, would fix nearly all the remaining differences, and give a Z-machine target styled runs rather than Markdown to parse on a 6502. That's the next change to the form, before the Z-machine backend: text nodes become runs (plain, bold, italic, heading, list item, line break, image) with the dynamic parts between them.
- **Some of the runtime's behaviour lives in the page.** Links waiting behind an `{{#animate "continue"}}`, and text boxes keeping their text when the section changes, are done by the runtime's DOM handling, not its text processing. The form needs to say them explicitly, as the interpreter now does.
- **Turns, visits and `previous`** are part of what a story sees (they're attributes), so every target has to keep them as the runtime does.

## Step 3: text rendered at compile time

The runtime runs a section's Handlebars, then renders the result with `marked`, and the browser reads the HTML. `src/render-text.ts` does the same when the story is compiled, with a placeholder for each dynamic part:

1. The text between the Handlebars goes into a Markdown string as it is, HTML and all, and each dynamic part (a link, `{{name}}`, an `{{#if}}`...) becomes a placeholder: two private-use characters around its number. A link's placeholder is an `<a>` with the link's text inside it, as the runtime's links are, so its text is rendered with the text around it.
2. `marked` renders the Markdown, and jsdom parses the HTML, as a browser would.
3. The HTML is walked as `--play` walks the page, into a flat stream of styled text (bold, italic, underline, strikethrough, code, heading level), paragraph and line breaks, list items, images and text boxes, with each dynamic part put back where its placeholder landed. A dynamic part in styled text (`**{{name}}**`) is wrapped in a `format` node with the style.

A block's text, such as an `{{#if}}`'s, is rendered on its own: as blocks (paragraphs, a quote, a list) if the `{{#if}}` starts a line and its text has lines in it, and then it's a block of its own in the text around it; or else inline, as part of the paragraph it's in. Setters in an HTML comment still run, as the runtime has already run the Handlebars in it. A `{{name}}` in an HTML attribute, such as a link to a web page's address, is left out with its element.

So a target gets text it can print straight away, with no Markdown or HTML to read: a Z-machine sets a text style for each run and starts a new line for each break.

### Results

The examples play as before: `coffeeshop` the same on every path to its endings, and `gameshow` until its timer.

**1,000 real Squiffy 5 stories** from groups 0 and 1, 2 runs of up to 40 links each, 29,833 steps compared:

| | Stories |
|---|---|
| Played the same on every run | **990 (99.0%)**, up from 906 |
| Text different | 8 |
| Sections or passages different | 2 |

What's left:

- **Buttons and other inputs.** `--play` shows `<input type="button">` as `[button box: "BUY"]`; the form leaves them out, as only the story's JavaScript makes them do anything.
- **A few unexplained text differences**, such as `**TICKET TAKER **` (bold with a space before its end), which the runtime shows with its asterisks and the prototype shows in bold. Both use the same `marked`, so the difference is somewhere in how the text reaches it.
- **The comparison's own clicks.** `--play` finds a link by its text before its number, loosely, so where two links' texts are alike, the comparison can click a different link from the one it meant. It clicks by text where that's unique, which leaves two stories.

### What step 3 found

- **Rendering at compile time is faithful.** Doing what the runtime does (`marked`, then the browser's HTML parsing) with placeholders gives the same text as the runtime 99% of the time, without a target ever seeing Markdown or HTML.
- **Where a dynamic part is matters.** An `{{#if}}` on its own lines is a block, and one in the middle of a sentence is inline, and the runtime's results depend on it. The form now says which, by how it's rendered.
- **HTML attributes are the one place placeholders can't go.** A dynamic part inside a tag (`<a href="...?score={{score}}">`) is lost with the element. That's fine for showing a value, but 98 stories (0.9%) have a link or a setter there, which can't be lowered.
- **Next: the Z-machine.** The form's text is now a stream a Z-machine can print directly. The next step is a backend that writes Inform 6 source from the form, for `coffeeshop` first.

## Step 4: the Z-machine

`src/zmachine/` builds a story into a Z-machine story file (`.z5`), which plays in any Z-machine interpreter: Frotz, Lectrote, Parchment in a browser, or Ozmoo on a Commodore 64. It writes Inform 6 source, which the Inform 6 compiler builds, as the quickest way to try it. A later version could write Z-code itself, in TypeScript, with no Inform 6, so the editor could make a `.z5` in the browser; the runtime below is written so that it could be carried over.

```bash
brew install inform6 frotz

# Build a story (its .inf and .z5 go in its build folder, or --out)
npx tsx prototypes/other-platforms/src/zmachine/build.ts examples/coffeeshop

# Play it
frotz examples/coffeeshop/build/coffeeshop.z5

# Play it in dfrotz beside the interpreter, choosing the same links (by their text, from the
# Z-machine's list of choices), and compare the text
npx tsx prototypes/other-platforms/src/zmachine/compare-z.ts examples/coffeeshop <scratch folder> --runs 10

# The same over a folder of Squiffy 5 stories
npx tsx prototypes/other-platforms/src/zmachine/compare-z-corpus.ts <folder> <scratch folder> --limit 200
```

`demo/` is a short story that shows what Coffee Shop doesn't use: a typewriter heading, a "continue" pause, a list from `{{#each}}`, `{{embed}}` with a parameter, `{{#once}}`, a setter into an object, `{{remove}}`, `{{join}}`, `@last` and `@clear`.

### How it works

- **No Inform library.** Squiffy has no parser, so a story is a bare `Main` and a small runtime (`runtime.inf`, about 750 lines of Inform 6), plus a routine for each section and passage's setters and text (`emit.ts`). Coffee Shop is a 60 KB `.z5`; the corpus stories average 52 KB.
- **Values** are handles into a heap of cells: null, true and false, numbers (16-bit), text (a string in the story file, or text the player typed, or made by `+` or `upper`, in a pool), lists and objects. A mark-and-sweep collector runs between turns, with the attributes as its roots. Attribute names, section and passage names, and constants are numbered when the story is built.
- **Text** is the form's styled runs: a `print` for each, with `@set_text_style` for bold, italic and fixed-width. A small layer holds back spaces and line breaks until there's text after them, so they collapse as they do on the web.
- **Links** in the text are shown where they are, in [brackets] and bold, so it's clear how much of the text is the link. After the text comes a list of the links that can be chosen now, numbered from 1 each time. The links on lines of their own at the end of a section or passage's text, with nothing after them, are only shown in the list, as it comes straight after them:

  ```
  Carla gives you the tour in four minutes flat: the till, the grinder,
  the cupboard where the oat milk hides, and the [espresso machine].
  ...
  You've got time to talk properly to one of them before the rush.

  1. espresso machine
  2. The woman with the laptop
  3. The man by the window
  >
  ```

  A link on its own line with more text after it is part of what's being said, so it stays in the text, as does one in a sentence or a list item:

  ```
  The door is locked.

  [Knock]

  If nobody answers, you could try the window.

  1. Knock
  2. Try the window
  3. Go home
  ```

  The player presses the number (one key, for up to 9 choices; with more, they type it and press Enter), or S, R or Q to save, restore or quit, which the first list explains. The list is only ever what can be chosen now: a passage link that's been used, or a link in a section the player has left, isn't in it, and one that's still waiting from earlier in the section is. So there are no old numbers to remember. (The first version numbered the links in the text itself, "the espresso machine [1]", from 1 in each section, which didn't show how much of the text was the link, and left numbers on the screen that sometimes worked and sometimes didn't.) Which links are at the end is worked out when the story is built, in the section or passage's own text (a link in a style, such as `*[[Leave]]*` or a heading, counts): a link at the end of an `{{#if}}` inside it stays in the text.
- **Text boxes** ask for their text where they are, with the placeholder as the prompt. The Z-machine gives typed text in lower case, so each word gets a capital letter, as names usually have.
- **Sections and passages** follow the interpreter's rules: the master section and `[]` passages, `[@after]`, `@1` to `@last`, `turns`, `previous`, visits, `{{goto}}`, `{{clear}}` (`@erase_window`), `{{#once}}`, `{{embed}}` with parameters and `{{content}}`, and `{{restart}}` (`@restart`).
- **Animations**: `{{#animate "typewriter"}}` writes its text to a memory stream, then shows two characters every tenth of a second, with timed input, if the interpreter can time input (the header says), and a key shows the rest. `{{#animate "continue"}}` shows its text and " [more]" and waits for a key. Other animations, `{{#style}}`'s effects and transitions show their text as it is, for now: the upper-window effects in "Animations and transitions" above are still to do.

### Results

**`coffeeshop`** plays the same on the Z-machine as in the interpreter on all 10 paths tried, to each of its endings, and the interpreter plays it as the runtime does: so Coffee Shop on the Z-machine is the same story as in the browser. **`demo`** is the same on all 5 paths tried.

**200 real Squiffy 5 stories** from groups 0 and 1, one run of up to 30 links each, with links shown as they are now (the comparison chooses each link by its text, from the Z-machine's list):

| | Stories |
|---|---|
| Played the same as the interpreter | 185 (92.5%) |
| Text or choices different | 12 |
| Stopped | 2 |
| Didn't build | 1 |

(With the first version's numbered links, it was 182. The comparison builds with `TESTING`, which shows typewriter text at once and keeps the links at the end of the text in it, as the interpreter shows them, so it compares the story's text and behaviour; which links are left out was checked by eye.) Of those that differed, in that run and the ones before it:

- **5 use characters the Z-machine can't show**: it has room for 97 characters beyond ASCII, 69 of which are accented Latin letters, so Cyrillic, Japanese, emoji and the like become "?". A story in another alphabet would need a font and table of its own (Ozmoo has some).
- **The rest were mostly the comparison's own**: square brackets in the author's text (which it strips from links), and `dfrotz` wrapping lines after hyphens. Others were bugs since fixed: `~` came out as `"` (Inform's `@{7E}` isn't a tilde; `@@126` is, but reads any digits after it as part of the number, which also made Inform crash on a backslash before a digit, `@@9271`, in one story), and a text box with no placeholder prompted with `>`, like the choice prompt. In one, `[[ go home]]`, the Z-machine shows "or go home" as the browser does, where `--play` (and so the interpreter) trims the link's text to "or[go home]".
- **One stopped** after showing a large inline image's `data:` address as text, and ran out of memory for text; **one** kept asking for input, which is still to look at.
- **A few** differ further into the text than the report shows, and in one the comparison can't tell apart two picture links with the same description.

Changing how links are shown turned up three things, now fixed: link texts are kept as text each turn, so the text pool is now collected too (live text is copied into the other half of the pool, and the halves swap); a `@repeat` passage's links are shown again each time, so a link the same as one that can still be chosen is that one, rather than another copy in the list (not for a once-only passage link, where each copy can be chosen once, as in the runtime); and when the table of 99 links is full, it's compacted, as nothing depends on a link's position. A 400-turn story that makes new text and links every turn plays to the end.

### What step 4 found

- **The form is enough for the Z-machine.** Nothing in the backend needed the original Squiffy source, Handlebars, Markdown or HTML: the styled runs, nodes, setters and expressions were all it used.
- **The Z-machine runtime is small.** About 750 lines of Inform 6 for values, a collector, text, links, sections and passages, text boxes and two animations. Written as Z-code directly, the same runtime would be a fixed block of code, and each story only its tables and routines.
- **16 bits is a real limit.** Numbers are whole and between -32768 and 32767 (bigger ones are refused when building, and division is whole), and the heap (3,500 cells) and text pool (6,000 bytes, not collected) are small. Most stories don't notice; a story that keeps adding to a list, or joining text every turn, would.
- **What the web does for free has to be written.** Word-wrapping is the interpreter's, but spaces, line breaks, showing links, choosing them, text box prompts and "the end" are the runtime's to get right. The comparison found each of these.
- **Choosing has to be designed for text.** A web page shows links as links, and every one on the screen that can be clicked is in reach. In text, links need marking, and a list of what can be chosen now, numbered afresh, works better than numbers in the text (see Links above). `dfrotz` shows two quirks of its own in transcripts: it prints the unfinished line again when it reads input (so the prompt shows as `> > 2`), and with a 24-line screen it can add a blank line in the list.
- **On a Commodore 64**: see below.

## Step 5: a Commodore 64

[Ozmoo](https://github.com/johanberntsson/ozmoo) is a Z-machine interpreter for the C64 (and the C128, Plus/4, MEGA65 and Commander X16), which makes a disk image with a story and itself on it. `build.ts --c64` builds a story for it, and makes the disk:

```bash
brew install vice acme exomizer
git clone https://github.com/johanberntsson/ozmoo.git <somewhere>

npx tsx prototypes/other-platforms/src/zmachine/build.ts examples/coffeeshop --out examples/coffeeshop/build/c64 --c64 <somewhere>/ozmoo

# Play it in VICE (or copy the .d64 to a real C64, with an SD2IEC or the like)
x64sc examples/coffeeshop/build/c64/c64_coffeeshop.d64
```

`--c64` writes a `.ozmoorc` next to the story, so Ozmoo uses the acme and exomizer on the PATH, and runs Ozmoo's `make.rb` (with Ruby) to make `c64_<name>.d64`.

### What it took

- **Memory.** Ozmoo has room for about 35 KB of a story's dynamic memory on a C64, and the runtime's tables (the heap, the text pool and the text buffers) made Coffee Shop 42 KB. Their sizes are constants a build can set, and `--c64` makes them smaller (1,800 heap cells, a 3,000-byte text pool, smaller buffers), which brings Coffee Shop and the demo to about 22 KB.
- **Nothing else.** The same Z-code plays: no changes for Ozmoo.

### What it looks like

Coffee Shop and the demo play on a C64 in VICE as in Frotz: the text wrapped to 40 columns by Ozmoo, links in [brackets] (the C64 has no bold, so the brackets are what marks them), the list of choices, one key to choose, the name prompt, `@clear`, `{{#each}}`, `{{embed}}`, the "continue" pause, and Ozmoo's own `MORE` when a passage is longer than the screen.

**SAVE and RESTORE work**, through Ozmoo's own screens: S asks for a save disk in drive 8 (a blank `.d64`, made with `c1541 -format "saves,01" d64 saves.d64`, attached in VICE), a slot and a comment, then for the story disk back, and R the same. A game saved in "Outside" and restored after starting again was back in "Outside", with its one choice. As Ozmoo clears the screen for these, the runtime now says "Saved." or "Restored." afterwards and shows the list of choices again (before, a restore left a bare `>`).

The checks were driven through VICE's remote monitor (`x64sc -remotemonitor`), typing with `keybuf` and taking screenshots with `screenshot`. They were run in warp mode, so the typewriter's speed on a real C64 hasn't been seen yet: it depends on Ozmoo saying in the header that it can time input, and otherwise the text appears at once.

## What we learned, and what's next

Steps 1 to 5 are step 4 of the plan in "Where to start": this section is what they found, and where this could go from here.

### What we learned

- **Most stories don't need a browser.** 84% of 11,510 Squiffy 5 stories lower completely to the intermediate form (73% in group 0, 11% in group 1). Most of the rest use JavaScript, `{{#if}}` with more than one value, or HTML that depends on the page.
- **Rendering text at compile time is the key idea.** Markdown and HTML become styled runs when the story is compiled, so a target never needs a Markdown parser or a DOM. That's why the Z-machine runtime is only about 800 lines of Inform.
- **Squiffy's semantics are now written down.** The interpreter plays 990 of 1,000 stories as the runtime does. Turns, visits, `@last`, once-only passages, "continue" links, and broken or empty links were defined only by the runtime's code before. Now `interpreter.ts` is a reference that any new target can be tested against, as `compare-z.ts` does.
- **Old hardware is enough.** Coffee Shop fits on a C64 in about 22 KB of dynamic memory, with save and restore working. 185 of 200 corpus stories play on the Z-machine as in the interpreter.
- **Text needs its own design for links.** Links shown in brackets, a list of the choices available now numbered afresh each turn, and no list repeating links that stand alone at the end: none of this came from the web version. Each non-web target will need decisions like these, made for it, and they're worth making with authors in mind, since an author may write differently for a target.

### What's next

The aim would be one thing that ships: **"Export for Z-machine" in the editor and the CLI**. It's the target this branch has proven, and through Ozmoo it reaches the C64, C128, Plus/4, MEGA65 and Commander X16 as well as every other Z-machine interpreter. In order:

1. **Move the core into the compiler.** `ir.ts`, `lower.ts`, `render-text.ts` and the portability report (`report.ts`) would become a real module (`squiffy-compiler/ir`, say), with proper tests, and `interpreter.ts` beside them as the oracle that targets are tested against. Every target depends on this, so it comes first. This is also the point to design the intermediate form properly, with #667 and Quest Viva 7 in mind (see "Open questions" above): it's still the shape steps 1 to 3 grew into. `render-text.ts` uses jsdom, which the compiler would need to do without in the browser (a `DOMParser` there, or an HTML parser that needs neither).
2. **Show portability while people write.** `--check` and the editor could say "this story can be exported for the Z-machine", or "can't, because of the JavaScript in section X". A `targets` list in `squiffy.json` could turn those warnings on, so only authors who want a target see them.
3. **A Z-code emitter in TypeScript, in place of Inform.** The editor runs in a browser and can't call Inform, and people exporting a story shouldn't need to install anything. An emitter in TypeScript, writing Z-code directly, could make the `.z5` in the browser: the runtime as a fixed block of Z-code, and each story's tables and routines after it. It's worth starting only once steps 1 and 2 are done, as the runtime's design is still changing, and it's cheap to change in Inform. `runtime.inf` is then its specification, and `compare-z.ts` its test.

Loose ends, none of them urgent:

- **Characters outside Latin-1** become "?", which caused most of the remaining corpus differences. Ozmoo has fonts for some other alphabets.
- **The typewriter at a C64's real speed** hasn't been seen: the checks in VICE all ran in warp mode.
- **Two corpus stories stopped** (one ran out of text pool showing a `data:` image's address, one kept asking for input), and **one didn't build** (an Inform error).
- **16-bit limits** (whole numbers up to 32767, a small heap) are only reported when building. The portability check could say so first.

Other targets, each another backend over the same intermediate form, and cheap once step 1 is done:

- **Game engines** (#667): the form as JSON, with a small runtime in C# or GDScript, tested against `interpreter.ts` as the Z-machine was.
- **Ebooks and paper**: for stories with no state (group 0), or by expanding every state (see above).
- **Quest Viva 7**, if its language and this form can share backends.

### Picking this up again

Everything is in `prototypes/other-platforms/`, run with `npx tsx` from the repository root after `npm run build`, as in the steps above. The Z-machine steps need `brew install inform6 frotz` (for `inform` and `dfrotz`), and the C64 one VICE, acme, exomizer and a clone of Ozmoo. The Squiffy 5 corpus the totals came from is private and kept out of the repository: only its totals are here. `demo/` is a story using most of what the Z-machine runtime does, and the quickest thing to try after a change:

```bash
npx tsx prototypes/other-platforms/src/zmachine/compare-z.ts prototypes/other-platforms/demo /tmp/z --runs 5
npx tsx prototypes/other-platforms/src/zmachine/compare-z.ts examples/coffeeshop /tmp/z --runs 10
```
