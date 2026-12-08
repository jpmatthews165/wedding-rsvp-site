// What a design-change request (from the website editor) may touch.
// Shared by the guard (.github/design/guard.mjs) and the Claude Code
// permission flags in .github/workflows/design-change.yml. Keep them in sync.
//
// Rule of thumb: how the GUEST site looks, and the editor tools for changing how it
// looks (format bar, fonts, theme, styles) — yes. How anything else works (RSVPs,
// guest data, sign-in, the API, publishing, this pipeline) — no.

// Files (or new files) Claude may edit. Matched against repo-relative paths.
export const ALLOWED = [
  // Guest site look
  /^src\/site\/Site\.jsx$/,
  /^src\/site\/RevealOnScroll\.jsx$/,
  /^src\/site\/CoverImage\.jsx$/,
  /^src\/site\/ThemeStyle\.jsx$/,
  /^src\/site\/SectionBackground\.jsx$/,
  /^src\/site\/sections\/[A-Za-z0-9]+\.jsx$/,   // section components, incl. new ones
  /^src\/components\/[A-Za-z0-9]+\.jsx$/,        // e.g. ParallaxBackground
  /^src\/index\.css$/,
  /^src\/content\/schema\.js$/,                 // section types & editable fields
  /^src\/content\/defaultContent\.js$/,
  /^src\/content\/theme\.js$/,                  // palettes & font choices
  /^tailwind\.config\.js$/,
  // Editor features about looks (e.g. a line-spacing control): how styles are stored,
  // validated and applied, and the editor controls that set them.
  /^src\/content\/fieldStyle\.js$/,
  /^src\/content\/readingOrder\.js$/,
  /^src\/site\/editing\.jsx$/,
  /^src\/site\/DragLayer\.jsx$/,
  /^src\/site\/phoneLayout\.js$/,
  /^src\/admin\/editor\/FormatBar\.jsx$/,
  /^src\/admin\/editor\/FontPicker\.jsx$/,
  /^src\/admin\/editor\/ThemePanel\.jsx$/,
  /^src\/admin\/editor\/ImageAdjust\.jsx$/,
  /^src\/admin\/editor\/FieldForm\.jsx$/,
  /^src\/admin\/editor\/googleFonts\.json$/,
];

// Inside allowed folders but still off-limits (behaviour / data / publishing).
export const PROTECTED = [
  /^src\/site\/sections\/useRsvp\.js$/,
  /^src\/site\/PreviewFrame\.jsx$/,
  /^src\/site\/PublicSite\.jsx$/,
];

// Written by the pipeline itself (.github/design/pending.mjs), never by Claude:
// the "Clean up" content patch + the draft it was made from. Data, not code, so the
// code checks below don't apply to it. Reset to null before a change is merged.
export const GENERATED = [/^src\/content\/designPending\.json$/];
export const isGenerated = (path) => GENERATED.some((r) => r.test(path));

export const isAllowed = (path) => isGenerated(path) || (ALLOWED.some((r) => r.test(path)) && !PROTECTED.some((r) => r.test(path)));

// Added lines may not contain these: no network, storage, secrets, raw HTML,
// dynamic code, or Firebase from visual files.
export const FORBIDDEN_CODE = [
  [/\bfetch\s*\(/, 'network request (fetch)'],
  [/XMLHttpRequest|WebSocket|EventSource|sendBeacon/, 'network request'],
  [/\/api\//, 'call to the site API'],
  [/firebase/i, 'Firebase access'],
  [/dangerouslySetInnerHTML|\.innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML/, 'raw HTML injection'],
  [/\beval\s*\(|new\s+Function\s*\(/, 'dynamic code'],
  [/\bimport\s*\(/, 'dynamic import'],
  [/document\.cookie|localStorage|sessionStorage|indexedDB/, 'browser storage'],
  [/process\.env|import\.meta\.env/, 'environment variables'],
  [/<script\b/i, 'script tag'],
  [/postMessage\s*\(/, 'cross-window messaging'],
];

// Packages visual files may import (besides relative files and CSS).
export const ALLOWED_PACKAGES = ['react', 'lucide-react'];
