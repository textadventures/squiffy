// As --play tidies its text: one space between words, no spaces at the ends of lines, and at most
// one blank line in a row
export const tidy = (text: string) => text
    .split("\n").map(line => line.replace(/\s+/g, " ").trim()).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
