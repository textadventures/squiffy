# Docs style guide

The rules for writing pages on the docs site (`src/content/docs/`). Every page
uses "STE-lite", except the home page and What's new. The tutorials use only
part of it.

This guide is adapted from Quest Viva's, which uses the same rules.

## STE-lite

STE-lite is a subset of [ASD-STE100 Simplified Technical
English](https://www.asd-ste100.org/). STE was made for aircraft maintenance
manuals. Its short sentences and fixed words are easy to scan. They are also
easy for a person who reads English as a second language, for machine
translation and for AI agents. We do not use all of STE. Its approved
dictionary is not openly licensed, and some of its words read stiffly in
documentation about stories.

The rules are there to make a page easy to read. A page that follows every
rule but sounds like a machine wrote it is not finished. Write as you would
explain something to a friend who is writing a story: plainly, but in a normal
voice.

### Where it applies

| Page | STE-lite? |
| --- | --- |
| Every page not listed below | Yes |
| `tutorial.mdx`, `tutorial-part-2.mdx` | Only for steps and words. Tutorials teach, and their voice is part of that. Write each set of clicks as numbered steps, use the words table, and keep the editor labels correct. The prose can keep its longer sentences. |
| "Why Squiffy?" in `coming-from-twine.mdx` | Only for steps and words, as for the tutorials. It compares Squiffy with Twine, and its voice is part of that. |
| `whats-new.mdx`, `index.mdx` | No |

The agent skill in `plugins/squiffy/skills/squiffy/` follows STE-lite too,
because AI agents read it. It is stricter than the docs pages: it has no
contractions, and no sentence is longer than 25 words.

### Sentences and paragraphs

- A sentence in a numbered step has 20 words or fewer.
- Aim for 25 words or fewer in any other sentence. The check rejects a
  sentence of more than 35.
- Do not split a sentence only to make it shorter. Keep a condition and its
  result together, and a reason with the thing it explains: "If you change the
  story, make a new link". Do not write "You can change the story. Then make a
  new link".
- Mix short and longer sentences. Several short ones in a row, or several
  that start with "So", "But" or "Then", read like a list of notes.
- A paragraph has 6 sentences or fewer, and one topic.
- An inline `code` span, a link or a "quoted" piece of text counts as one
  word. So a long editor label or a line of a story in quotes does not push a
  sentence over the limit.
- A sentence that lists more than three things is often easier to read as a
  bulleted list.

### Instructions

- Write a procedure as numbered steps.
- Give one action in each step. "Open the **Publish** menu" and "Select **A
  link**" are two steps.
- Use the imperative: "Add `@clear`", not "You should add `@clear`" or
  "`@clear` can be added".
- Put a condition before the action: "If the story has more than one file,
  …".
- Put a warning before the step it applies to, not after it.

### Grammar

- Use the active voice. "Squiffy shows the text", not "the text is shown".
- Use simple tenses: present, past and future.
- Do not use phrasal verbs when a single verb exists: "remove", not "take
  out"; "choose", not "pick out".
- Do not use dashes to join two ideas in one sentence. Write two sentences, or
  join them with "so", "because" or "but".
- Do not put a second idea in brackets in the middle of a sentence. Write it
  as a sentence of its own.

### Contractions

Use the common contractions, as you would when you speak: "don't", "can't",
"isn't", "it's", "you'll", "you've". Use them on every page except the agent
skill.

- Write "do not" or "cannot" in full where the "not" is a warning that the
  reader has to notice: "Do not change the `id`".
- Do not use less common ones, such as "there'd", "it'll" or "who've", or a
  noun with "is" ("the story's published"), which looks like a possessive.

### Words

- Use one word for one concept, and one meaning for one word. For example:
  - "show" is what Squiffy does with text. Do not also use "print",
    "display" and "output" for it in prose. "Output" is still correct for
    what a command writes in a terminal.
  - The "player" plays the story. "You" are the author.
  - The player "clicks" a link. Use "choose" for a choice that is not a
    click, such as choosing a file.
  - A value that the story keeps is an "attribute". "Variable" is only for
    JavaScript.
- Use the exact label of an editor control, in quotes or bold, even if it
  breaks a rule here. It is the text that the author sees.
- Squiffy terms such as section, passage, link, attribute, helper, setter and
  master section are technical names. Use them with their Squiffy meaning
  only.
- Use plain connectives: "so", "because", "but", "then", "also".
- Use the possessive: "the section's text", not "the text of the section".
  Keep "of" when the possessive makes a long chain.
- Use the everyday word, not a formal one. Short sentences already make the
  text simple. Formal words only make it stiff.
- Use "might" for something that is possible but not certain, "should" for
  advice, and "must" only for a rule: something that does not work, or is not
  allowed, any other way.

These words are not house style. The check rejects them:

| Do not use | Use |
| --- | --- |
| thus, hence, therefore | so |
| in order to | to |
| whilst | while |
| utilise, utilize | use |
| operate (for something that works) | work |
| sufficient | enough |
| occur | happen |

These words are not rejected by the check, but use the everyday word when it
means the same:

| Formal | Everyday |
| --- | --- |
| immediately (for time) | straight away, at once |
| one time, two times | once, twice |
| approximately | about |
| a maximum of | up to |
| the remainder | the rest |
| correct (a choice, a value) | right, or say what is good about it |
| possibly | might, or an "if" |
| a person, each person | someone, everyone, anyone who |

### Where STE-lite is different from STE

- We do not use STE's approved dictionary. Use common, everyday words with
  one meaning instead, such as "so", "work" and "check".
- Quoted text counts as one word for the sentence limits.
- STE does not permit contractions, "might" or "should". We use all of them.
- STE's limit of 25 words is a target for us, not a rule.

### Changing a page

Short, plain sentences make a vague claim easy to see. If a sentence sounds
odd after you simplify it, the original was probably vague or incorrect too.
Find out what the original meant, then write that. Do not only change the
words. Check the code when you are not sure.

After you change a page, read it again as a whole, and compare it with the
original. Make sure that each sentence
still says something true and useful, and that no step or condition was lost.
The check cannot find these problems. Look for these, which simplifying often
causes:

- An "it" or "they" that can refer to more than one thing. Use the noun.
- Advice that became a rule ("should" to "must"), or a possibility that became
  a fact ("might" to "does").
- A sentence that only led into the next one, and means nothing now that the
  rest has gone. Remove it.
- A permission where the original gave a rule or a condition: "A section can
  link to X. Then the editor warns" in place of "If a section links to X, the
  editor warns".
- "And not" or "but not" in place of "without": "you can keep the file, but not
  make it part of the story" reads as something that you cannot do. Write "to
  leave the file out of the story, but keep it in the folder".
- "Also" for "even" or "including", and "possibly" for "might" or "probably".
  These words are not wrong, but they read stiffly.

Do not change a heading unless you must. A heading is an `#anchor`, and other
pages and `public/_redirects` link to it. The site build fails if a redirect's
anchor is missing.

## The check

`npm run check-style` in `site/` runs
[`scripts/check-style.mjs`](scripts/check-style.mjs). It checks every page,
except the pages in `EXEMPT_PAGES`, and every file of the agent skill. So a new
page is checked automatically. It checks the sentence and paragraph lengths
and the words in the first table above. The sentence limit is 35 words on a
docs page, and 25 in the agent skill. On a tutorial page in `TUTORIAL_PAGES`, it
checks only the numbered steps and the words. CI runs it. A person must check
the other rules.

`LIGHT_SECTIONS` in the script lists sections that get the tutorials' lighter
check on a page that is otherwise STE-lite. A section is a `## ` heading and
the text under it, up to the next `## ` heading. If you rename a heading in
`LIGHT_SECTIONS`, change it there too.
