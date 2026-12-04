---
name: squiffy
description: Write, edit, check and play Squiffy interactive stories. Use when working with .squiffy files, a squiffy.json project file, or a Squiffy story or gamebook, including writing sections, passages, links, attributes and {{...}} text, and checking or playtesting a story with the Squiffy command-line tool.
---

# Writing Squiffy stories

Squiffy is a language for choice-based interactive stories. A story is one or more `.squiffy` text files, usually with a `squiffy.json` project file, which build into a web page. Full docs: https://squiffystory.com (an index for AI agents is at https://squiffystory.com/llms.txt).

## First, read squiffy.json

Before writing anything, look for `squiffy.json` in the story's folder. **It changes the rules for setting attributes:**

- **With `squiffy.json` (Squiffy 7 rules):** text goes in quotes, and another attribute is written by its plain name.
  `@set weapon = "sword"`, `@set best = score`, `[[Go]](next, name = "Bob", gold += price)`
- **Without it (Squiffy 6 rules):** text has no quotes, and another attribute has an `@`.
  `@set weapon = sword`, `@set best = @score`, `[[Go]](next, name = Bob, gold += @price)`

Numbers, `true`/`false`, `@set has_key`, `@set not has_key`, `:=`, `@inc` and `@dec` are the same in both. Match the story's existing style. Do not add a `squiffy.json` to a story without asking, because it changes how Squiffy reads the story's existing setters. `--convert-v6` converts the setters and adds a `squiffy.json`.

`squiffy.json` also names the main file (`"main"`), where the story starts. With it, every `.squiffy`, `.css` and `.js` file in the folder is part of the story, without `@import`.

## Core syntax

```squiffy
@title The Cellar
@start top

[[top]]:
@set gold = 0
You're at the top of the cellar steps. You could [listen], or [[go down]](cellar, lamp = true).

[listen]:
Something drips below.

[[cellar]]:
It's dark.{{#if lamp}} Your lamp shows a [chest].{{/if}} [[Go back up]](top), or [[leave by the back door]](outside).

[chest]:
@inc gold 5
You find {{gold}} gold.

[[outside]]:
@end
You step out into the night with {{gold}} gold. THE END.
```

- `[[name]]:` starts a **section**. `[[name]]` or `[[link text]](name)` links to one. Going to a new section turns off every earlier link.
- `[name]:` starts a **passage** inside the section above it. `[name]` or `[link text](name)` links to one. Passage links can be clicked in any order, once each, until the player leaves the section. Coming back to a section shows it again with fresh passage links, so guard one-off rewards with an attribute: `{{#unless chest_open}}[chest]{{/unless}}`. Any text in single square brackets is a passage link.
- Links can set attributes: `[[Buy]](shop, gold -= 3, has_sword = true)`.
- `+++Link text` ends the section with a link to a new, unnamed section that follows.
- `@set`, `@inc`, `@dec`, `@unset`, `@clear`, `@end`, `@repeat`, `@class`, `@tag`, `@transition`, `@leave` are directives: one on each line, at the start of a section or passage. They always run when Squiffy shows their section or passage, even inside `{{#if}}`. To change attributes only when a condition is true, use the `{{set}}` and `{{inc}}` helpers. To clear the screen only when a condition is true, use `{{clear}}`.
- `{{...}}` is the Handlebars text processor: `{{gold}}`, `{{= price * 2}}`, `{{#if gold > 5 and not has_key}}...{{else}}...{{/if}}`, `(seen "chest")`, `{{goto "end"}}`, `{{embed "map"}}`. Helpers take subexpressions in `( )`, never nested `{{ }}`.
- `@end` marks a section as an ending. A section with no links out and no `@end` is a "dead end", and `--check` warns about it. `--check` also warns about `@end` in a section that links to a section other than the start.
- Text is Markdown, and HTML works. Blank lines separate paragraphs.
- Lines indented four spaces (or a tab) at the start of a section or passage are JavaScript.
- Text before the first `[[section]]:` is the start of the story (a section called `_default` in CLI output), unless `@start` names another.
- `@import file.squiffy` adds another file, in a story without `squiffy.json`.

## The edit, check, play loop

The Squiffy command-line tool runs with `npx` (Node.js required). Run it in the story's folder (the one with `squiffy.json`), or give it the `.squiffy` file for a story without one. After every change:

1. **Check:** `npx @textadventures/squiffy-cli --check --json`
   This lists problems, each with its file, line, column, severity and code. It finds:
   - compile errors, such as `{{...}}` text that is not valid (`squiffy/template-syntax`). For example, `{{round + 1}}` for `{{= round + 1}}`.
   - JavaScript that does not parse, often story text indented by mistake (`squiffy/javascript-syntax`)
   - broken links
   - unreachable sections (`squiffy/unreachable-section`)
   - links in the story to a `@test` section (`squiffy/link-to-test-section`)
   - dead ends (`squiffy/dead-end`)
   - a section with `@end` that links on to a section other than the start (`squiffy/end-with-way-out`)
   - sound on the first screen, which browsers do not play before a click (`squiffy/sound-on-first-screen`)
   - a bare `{{name}}` that is not a helper or an attribute that the story sets (`squiffy/unknown-name`). It shows nothing, so it is a typo or a missing helper.
   - Twine code pasted in (`squiffy/twine-syntax`). This is a link such as `[[Go in->Cave]]` or `[[Go in|Cave]]`, or a Harlowe hook such as `(if: $key)[...]`. In Squiffy, the link is `[[Go in]](Cave)`.

   The exit code is 1 if there are errors. Fix errors. Fix warnings, or ask the author. An unreachable section can be unfinished work that they want to keep.

   Some warnings are deliberate, or wrong, such as for an attribute that JavaScript sets with a computed name. To turn off a warning:
   - For a section, put `{{!-- squiffy-ignore code --}}` in the section, after any indented JavaScript.
   - For the whole story, put the comment in the master section, `[[]]:`. Or add the code to `"ignore"` in `squiffy.json`, such as `"ignore": ["dead-end"]`.

   The code is the part after `squiffy/`. Attribute names can follow `unknown-name`: `{{!-- squiffy-ignore unknown-name board score --}}`. Turn off a warning only when the author agrees.
2. **Play** one step at a time, as a player does:
   `npx @textadventures/squiffy-cli --play --save game.json --json`
   This shows the start and the numbered choices. Then click one link in each run. Read the result before you choose the next link. The JSON has every step so far in `steps`. Read the last step, and `choices`:
   `npx @textadventures/squiffy-cli --play --save game.json --choose "go down" --json`
   `--choose` takes a link's text or number. Other options:
   - `--start section` starts in another section.
   - `--input name=Ann` fills in a text box.
   - `--attributes` shows the attributes.
   - `--seed 1` makes random choices the same each time.

   To start again, delete `game.json`. The CLI reports errors in the story, such as bad JavaScript, with exit code 1.

   A section that starts with `+++` or `---` has no name of its own. In the JSON, it has an internal name such as `_continue3`. `sectionLabels` says which section it is, such as `the "+++Continue..." after "cellar"`. Use that label when you talk to the author.

   For a long story, with dozens of clicks or more, one second for each run adds up. So write a script that plays the whole story in one run. The script starts `npx @textadventures/squiffy-cli --play --interactive --json`, then writes one line to standard input for each step:
   - a link's text or number
   - `:input name=value`, to fill in a text box
   - `:attributes`

   For each line, the CLI writes one line of JSON, as `--play --json` does. Its `steps` contains only that line's steps. The first line of JSON is the start. If a link is not there, the JSON has `stopped`, and play continues. Play ends when the input ends. `--save`, `--choose`, `--seed` and `--record` work with `--interactive` too.
3. **Play at random:** `npx @textadventures/squiffy-cli --random 50 --json`
   This finds problems in places that you might not go to. It reports errors, dead ends, the endings reached and the sections never visited. Each problem has the options that play the story to it again. For example: `--play --seed 7 --choose 'go down' --choose 'Go back up'`. For a long route, it gives `--choices build/random/problem-1.txt`, a file with one link on each line. Run these options with `--play` to see the problem.

   **Run the author's tests**, if the story has `.squiffy-test` files: `npx @textadventures/squiffy-cli --test --json`
   Each test is a recorded playthrough. A failure gives the step, and how it is different:
   - a link that is gone
   - a different section
   - an attribute with a different value
   - an error

   If the author changed the story on purpose, `--test --update` records the failing tests again. But ask before you do that, because it changes what the tests expect. To record a new test, use `--play --choose ... --record tests/name.squiffy-test`. Add `--seed` and `--input` if necessary.

   Some attributes are only bookkeeping. To stop a test checking them, do one of these:
   - Record the test with `--ignore name`. You can use it more than once, and `*` matches any characters.
   - Add an `ignore told seen_*` line to the test file, before its first `went` line.

   `ignore *` checks only links, sections and passages. Sometimes a change to bookkeeping makes a test fail, but the story plays the same. Then suggest `--ignore` to the author, and not `--update`.
4. **Build** the playable page when the author asks: `npx @textadventures/squiffy-cli`, with no options. With `squiffy.json`, it writes to `build/`. Without it, it writes next to the file, and stops rather than write over a file there that an earlier build didn't make, or one the story `@import`s. Other options:
   - `--serve` serves the page on http://localhost:8282, for this computer only. For a phone on the same network, add `--host 0.0.0.0`.
   - In the served page, the author can start at any section. They add `?start=section name` to the address, or use the flag button's list. See references/project.md, "Starting at a later section".
   - `--inline` makes one HTML file.

Time is virtual in `--play` and `--random`. Animations, `{{goto ... after=}}` and `{{#every}}` happen immediately. A `{{#every}}` that never stops is stopped after 20 times. Scripts that a story adds to its page do not run.

If the CLI says that it does not know `--check`, `--play`, `--random` or `--test`, it is an older version. Try `npx @textadventures/squiffy-cli@latest`, or `@beta` if the story uses something from a beta. Or tell the author to update.

**Converting** a story from elsewhere, when the author asks:

- `npx @textadventures/squiffy-cli mygame.html --convert-twine` converts Twine's published or archive HTML, or Twee, in Harlowe or SugarCube.
- `mygame.quest --convert-quest` converts a Quest gamebook, or its `.aslx` file.

Each makes a new story folder next to the file. For another folder, use `--out folder`. `twine-import.txt` or `quest-import.txt` lists what could not be converted exactly. Read it, and `--check` the result. `story.squiffy --convert-v5` converts a Squiffy 5 story where it is, and `--convert-v6` converts a Squiffy 6 story. Both keep `.bak` copies of the files that they change.

Do not write `game.json`, `build/` or `random/` output into the author's story files. When you finish, delete the scratch save files that you made.

## Writing well for Squiffy

- Give each section a short, unique name. Passage names must be unique within their section.
- Every section should lead somewhere or end with `@end`. Aim for `--check` with no warnings, and `--random` with no problems.
- Use passages for looking around within a scene, and sections for decisions that move the story on.
- Write for every player: alt text on images, link text that makes sense by itself, and no information that only colour or sound gives (references/accessibility.md).
- Keep the author's voice, formatting and naming conventions. Ask before restructuring their story.

## Reference files

Read these when you need more than the above:

- [references/syntax.md](references/syntax.md): every kind of section, passage, link and directive, master sections, `@start`, `@title`, `@repeat`, `@clear`, `@end`, embedding and `{{goto}}`. Read when writing structure beyond basic sections and links.
- [references/attributes.md](references/attributes.md): setting attributes in Squiffy 7 and Squiffy 6, link setters, calculations, conditions, arrays, objects, `seen`/`visits`/`turns`/`previous`. Read before you write a `@set` or link setter that you are not sure about.
- [references/helpers.md](references/helpers.md): every `{{helper}}`, with its parameters. Read before using a helper not shown above.
- [references/dynamic-text.md](references/dynamic-text.md): random text, animation, transitions, replace, rotate, sequence, live text and delays.
- [references/project.md](references/project.md): `squiffy.json` (main, exclude, panels, player settings, saves, Back button, strings). Starting at a later section to test it (`?start=`, `@test`). Stories in several files, `@import`, images, music and sound.
- [references/player-input.md](references/player-input.md): asking the player for text, with validation.
- [references/styling.md](references/styling.md): CSS variables, `@class` and the class helpers, custom transitions.
- [references/accessibility.md](references/accessibility.md): writing a story that works with the keyboard and screen readers: alt text, link text, colour, timers, sound, text box labels. Read before adding images, timers, text boxes or custom HTML.
- [references/javascript.md](references/javascript.md): JavaScript in sections, `@ui`, the `squiffy` API, custom helpers and animations.
