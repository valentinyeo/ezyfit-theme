// The two Click Shades themes no script or workflow in this repo may target: the live shop and the
// previous live theme kept as a backup. Every gates*.mjs and shot.mjs calls refuseLiveTheme(id).
export const LIVE_THEMES = ['158330912924', '149894070428'];

export function refuseLiveTheme(theme) {
  if (!LIVE_THEMES.includes(String(theme))) return;
  console.error(`Refusing: ${theme} is a live Click Shades theme (${LIVE_THEMES.join(' or ')}). Use the draft or a fresh unpublished QA theme.`);
  process.exit(2);
}
