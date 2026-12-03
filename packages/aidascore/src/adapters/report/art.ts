/**
 * Inline SVG.
 *
 * Monoline, geometric, drawn in `currentColor` so every mark inherits the
 * theme and nothing needs a second asset for dark mode. No external files, so
 * the report stays a single portable page.
 */

const A = (body: string): string =>
  `<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

/** Archetype illustrations, keyed by the id the archetype carries. */
export const ARCHETYPE_ART: Record<string, string> = {
  // Several strands led from one point.
  conductor: A(`<circle cx="14" cy="32" r="5"/>
    <path d="M19 32h6M25 32c8 0 8-14 16-14M25 32c8 0 8 14 16 14M25 32h16"/>
    <circle cx="45" cy="18" r="4"/><circle cx="45" cy="32" r="4"/><circle cx="45" cy="46" r="4"/>`),

  // Descending into a single deep shaft.
  diver: A(`<path d="M32 8v34"/><path d="M24 34l8 10 8-10"/>
    <path d="M12 52h40" stroke-dasharray="3 4"/><circle cx="32" cy="8" r="4"/>`),

  // Scanning a wide field before acting.
  surveyor: A(`<circle cx="27" cy="27" r="14"/><path d="M37 37l14 14"/>
    <path d="M27 21v12M21 27h12"/>`),

  // Straight arrow, no detour.
  shipper: A(`<path d="M8 40L26 22l8 8L56 8"/><path d="M56 8v14M56 8H42"/>
    <path d="M8 52h48" stroke-dasharray="3 4"/>`),

  // Working at the break.
  troubleshooter: A(`<path d="M34 6L16 36h14l-4 22 20-32H32z"/>
    <path d="M8 20h6M8 44h6M50 20h6M50 44h6"/>`),

  // Machinery at scale.
  operator: A(`<circle cx="22" cy="24" r="8"/><circle cx="42" cy="40" r="8"/>
    <path d="M22 8v6M22 34v6M8 24h6M30 24h6M42 24v6M42 50v6M28 40h6M50 40h6"/>`),
};

/** Badge icons, keyed by badge id. */
export const BADGE_ART: Record<string, string> = {
  century: A(`<circle cx="32" cy="32" r="20"/><path d="M32 20v12l8 6"/>`),
  "night-owl": A(
    `<path d="M44 34a16 16 0 11-14-18 13 13 0 0014 18z"/><circle cx="42" cy="18" r="2"/>`,
  ),
  "early-bird": A(
    `<circle cx="32" cy="34" r="9"/><path d="M32 16v6M32 46v6M18 34h-6M52 34h-6M22 24l-4-4M42 24l4-4"/>`,
  ),
  "weekend-warrior": A(`<rect x="12" y="16" width="40" height="34" rx="4"/>
    <path d="M12 26h40M22 10v10M42 10v10"/><path d="M38 36l4 4 8-8"/>`),
  marathoner: A(`<path d="M14 46l8-16 10 6 8-18 10 12"/><circle cx="22" cy="30" r="3"/>
    <path d="M10 52h44"/>`),
  polyglot: A(`<circle cx="20" cy="24" r="7"/><circle cx="44" cy="24" r="7"/>
    <circle cx="32" cy="42" r="7"/><path d="M26 27l-6 9M38 27l6 9M27 24h10"/>`),
  trailblazer: A(`<path d="M16 52V12l24 8-24 8"/><path d="M16 52h30"/>`),
  "tool-smith": A(
    `<path d="M40 12a10 10 0 00-12 14L14 40a4 4 0 006 6l14-14a10 10 0 0012-14l-7 7-6-2-2-6z"/>`,
  ),
  unbroken: A(`<path d="M10 40h10l6-18 8 30 7-24 5 12h8"/>`),
  "clean-hands": A(`<path d="M32 8l18 8v14c0 12-8 20-18 26-10-6-18-14-18-26V16z"/>
    <path d="M24 32l6 6 12-12"/>`),
  contained: A(`<rect x="12" y="12" width="40" height="40" rx="6"/>
    <rect x="24" y="24" width="16" height="16" rx="3"/>`),
  "proof-driven": A(`<rect x="14" y="10" width="36" height="44" rx="4"/>
    <path d="M22 26l5 5 11-11M22 40h20"/>`),
  "context-keeper": A(`<ellipse cx="32" cy="18" rx="18" ry="7"/>
    <path d="M14 18v12c0 4 8 7 18 7s18-3 18-7V18"/>
    <path d="M14 30v12c0 4 8 7 18 7s18-3 18-7V30"/>`),
  "deep-delegator": A(`<circle cx="32" cy="16" r="6"/><circle cx="16" cy="46" r="6"/>
    <circle cx="32" cy="46" r="6"/><circle cx="48" cy="46" r="6"/>
    <path d="M32 22v10M32 32H16v8M32 32h16v8M32 32v8"/>`),
};

/**
 * One mark per tab, so a page announces what it is before any text is read.
 * Each says something about its own page rather than being decorative: the
 * failure mark is a line that breaks, the readiness mark is a repository with a
 * check run over it, the drag mark is an anchor.
 */
export const TAB_ART: Record<string, string> = {
  // A working rhythm, traced.
  p1: A(`<path d="M6 38c7 0 7-18 14-18s7 26 14 26 7-22 14-22 7 14 10 14"/>
    <circle cx="20" cy="20" r="3"/>`),

  // A distribution over an axis.
  p2: A(`<path d="M8 50h48"/><path d="M14 50V36M24 50V22M34 50V16M44 50V28M52 50V40"/>
    <path d="M10 40c9-26 35-26 46 2" stroke-dasharray="3 3"/>`),

  // Odds and ends.
  p3: A(`<rect x="14" y="14" width="36" height="36" rx="7"/>
    <circle cx="26" cy="26" r="2.5"/><circle cx="38" cy="26" r="2.5"/>
    <circle cx="26" cy="38" r="2.5"/><circle cx="38" cy="38" r="2.5"/>`),

  // Weight on the line.
  p4: A(`<path d="M32 12v32"/><circle cx="32" cy="10" r="4"/><path d="M21 26h22"/>
    <path d="M14 38c0 10 8 16 18 16s18-6 18-16"/>`),

  // A run that climbs, snaps, and resumes somewhere else.
  p5: A(`<path d="M8 48l12-12 6 6"/><path d="M38 28l18-18"/>
    <path d="M28 36l10 10M38 36l-10 10"/>`),

  // Momentum that is already paying.
  p6: A(`<path d="M10 44l12-12 8 8 14-18"/><path d="M44 22h10v10"/>
    <circle cx="22" cy="32" r="3"/>`),

  // A repository, checked.
  p7: A(`<rect x="10" y="14" width="44" height="36" rx="4"/><path d="M10 26h44"/>
    <path d="M17 20h7"/><path d="M22 37l6 6 13-14"/>`),

  // Practice held inside a guard.
  p8: A(`<path d="M32 8l18 8v14c0 12-8 20-18 26-10-6-18-14-18-26V16z"/>
    <path d="M28 26l-5 6 5 6M36 26l5 6-5 6"/>`),

  // Planted, and owned.
  p9: A(`<path d="M18 54V10"/><path d="M18 12h26l-6 8 6 8H18"/><path d="M10 54h22"/>`),
};

/** What each tab is for, in one line. The nav already carries the name. */
export const TAB_LINE: Record<string, string> = {
  p1: "How you and your agents actually work, described from what happened",
  p2: "The numbers behind this window",
  p3: "Odds and ends from the window",
  p4: "What is costing you the most time right now",
  p5: "Where runs break down, and what each break costs you",
  p6: "Patterns already paying off, worth keeping",
  p7: "How ready this repository is for an agent to work in",
  p8: "Security and practice signals found in your sessions",
  p9: "What to change next, and what it is worth",
};

/** Small tab and section marks. */
export const ICON = {
  bolt: A(`<path d="M34 6L16 36h14l-4 22 20-32H32z"/>`),
  shield: A(`<path d="M32 8l18 8v14c0 12-8 20-18 26-10-6-18-14-18-26V16z"/>`),
  chart: A(`<path d="M12 52V28M26 52V14M40 52V34M54 52V20"/>`),
  spark: A(
    `<path d="M32 10v12M32 42v12M10 32h12M42 32h12M18 18l8 8M46 46l-8-8M46 18l-8 8M18 46l8-8"/>`,
  ),
};

export function art(map: Record<string, string>, key: string): string {
  return map[key] ?? ICON.spark;
}
