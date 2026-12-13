// The docs site. A beta build of the app points at the beta docs (VITE_DOCS_URL), as the 6.x
// editor does.
export const DOCS_URL: string = import.meta.env.VITE_DOCS_URL || "https://squiffystory.com";
export const GITHUB_URL = "https://github.com/textadventures/squiffy";
export const GAMES_URL = "https://textadventures.co.uk/games/platform/squiffy";
export const ISSUES_URL = "https://github.com/textadventures/squiffy/issues";
// Also in desktop/src/menu.ts, for the desktop app's Help menu
export const FORUM_URL = "https://textadventures.co.uk/forum/squiffy";
export const DISCORD_URL = "https://textadventures.co.uk/community/discord";
