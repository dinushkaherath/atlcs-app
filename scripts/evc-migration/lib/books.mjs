// Bible book table + reading-label parser compatible with atlcs-app's
// public/bible-references.js parseGetRootedReading/expandGetRootedReading
// semantics (audited 2026-12-18): labels are "Book C" or "Book C-D", parts
// separated by ";" or "&", single-chapter books may be bare ("Jude").
// Chapter marks are "<bookIndex>:<chapter>" with bookIndex 0-based in
// canonical order. Reimplemented here so the importer is standalone;
// acceptance tests must spot-check marks against atlcs itself.

export const BOOKS = [
  ['Genesis', 50], ['Exodus', 40], ['Leviticus', 27], ['Numbers', 36],
  ['Deuteronomy', 34], ['Joshua', 24], ['Judges', 21], ['Ruth', 4],
  ['1 Samuel', 31], ['2 Samuel', 24], ['1 Kings', 22], ['2 Kings', 25],
  ['1 Chronicles', 29], ['2 Chronicles', 36], ['Ezra', 10], ['Nehemiah', 13],
  ['Esther', 10], ['Job', 42], ['Psalms', 150], ['Proverbs', 31],
  ['Ecclesiastes', 12], ['Song of Solomon', 8], ['Isaiah', 66], ['Jeremiah', 52],
  ['Lamentations', 5], ['Ezekiel', 48], ['Daniel', 12], ['Hosea', 14],
  ['Joel', 3], ['Amos', 9], ['Obadiah', 1], ['Jonah', 4], ['Micah', 7],
  ['Nahum', 3], ['Habakkuk', 3], ['Zephaniah', 3], ['Haggai', 2],
  ['Zechariah', 14], ['Malachi', 4], ['Matthew', 28], ['Mark', 16],
  ['Luke', 24], ['John', 21], ['Acts', 28], ['Romans', 16],
  ['1 Corinthians', 16], ['2 Corinthians', 13], ['Galatians', 6], ['Ephesians', 6],
  ['Philippians', 4], ['Colossians', 4], ['1 Thessalonians', 5], ['2 Thessalonians', 3],
  ['1 Timothy', 6], ['2 Timothy', 4], ['Titus', 3], ['Philemon', 1],
  ['Hebrews', 13], ['James', 5], ['1 Peter', 5], ['2 Peter', 3],
  ['1 John', 5], ['2 John', 1], ['3 John', 1], ['Jude', 1], ['Revelation', 22],
];

// Abbreviations + display names mirroring atlcs bible-references.js.
const ABBREVIATIONS = [
  'ge gen gn', 'ex exo', 'lev lv', 'nu num nm', 'deut dt', 'josh jos', 'judg jdg', 'ru rth',
  '1sa 1sam', '2sa 2sam', '1ki 1kgs', '2ki 2kgs', '1ch 1chr', '2ch 2chr', 'ezr', 'neh', 'est', 'jb',
  'ps psa psalm', 'pr prov', 'ecc eccl', 'song sos cant songofsolomon songofsongs',
  'isa is', 'jer je', 'lam', 'ezek eze', 'dan dn', 'hos ho', 'jl', 'am', 'ob obad', 'jon', 'mic mi',
  'nah na', 'hab', 'zeph zep', 'hag', 'zech zec', 'mal',
  'mt mat matt', 'mk mrk', 'lk luk', 'jn joh', 'ac act', 'ro rom', '1co 1cor', '2co 2cor', 'gal ga',
  'eph', 'phil php', 'col', '1th 1thes 1thess', '2th 2thes 2thess',
  '1ti 1tim', '2ti 2tim', 'tit', 'phm philem', 'heb', 'jas jam', '1pe 1pet', '2pe 2pet',
  '1jn 1joh', '2jn 2joh', '3jn 3joh', 'jud', 'rev re',
];
const DISPLAY = [
  'Gen', 'Exo', 'Lev', 'Num', 'Deut', 'Josh', 'Judg', 'Ruth',
  '1 Sam', '2 Sam', '1 Kings', '2 Kings', '1 Chron', '2 Chron', 'Ezra', 'Neh', 'Esth', 'Job',
  'Psa', 'Prov', 'Eccl', 'S.S.', 'Isa', 'Jer', 'Lam', 'Ezek', 'Dan', 'Hosea', 'Joel', 'Amos',
  'Obad', 'Jonah', 'Micah', 'Nahum', 'Hab', 'Zeph', 'Hag', 'Zech', 'Mal',
  'Matt', 'Mark', 'Luke', 'John', 'Acts', 'Rom', '1 Cor', '2 Cor', 'Gal', 'Eph', 'Phil', 'Col',
  '1 Thes', '2 Thes', '1 Tim', '2 Tim', 'Titus', 'Philem', 'Heb', 'James', '1 Pet', '2 Pet',
  '1 John', '2 John', '3 John', 'Jude', 'Rev',
];

const key = (v) => v.toLowerCase().replace(/[.\s]/g, '');

export function bookIndex(value) {
  if (typeof value !== 'string') return -1;
  const k = key(value);
  return BOOKS.findIndex(([name], i) =>
    key(name) === k || key(DISPLAY[i]) === k || ABBREVIATIONS[i].split(' ').includes(k));
}

/**
 * Parse a reading label strictly: every ;- or &-separated part must parse.
 * Returns [{book, startChapter, endChapter, label}] or [] if any part fails
 * (atlcs strict mode). Verse-level labels like "John 3:16" do NOT parse —
 * atlcs plans are chapter-granular; such portions are reported, not guessed.
 */
export function parseReading(label) {
  if (!label || typeof label !== 'string') return [];
  const parts = label.split(/\s*&\s*|\s*;\s*/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return [];
  const passages = parts.map((part) => {
    const match = part.match(/^(.+?)\s+(\d+)(?:\s*[—–-]\s*(\d+))?$/u);
    if (match) {
      const book = bookIndex(match[1]);
      const startChapter = Number(match[2]);
      const endChapter = Number(match[3] ?? match[2]);
      if (book < 0 || startChapter < 1 || endChapter < startChapter || endChapter > BOOKS[book][1]) return null;
      return { book, startChapter, endChapter, label: part };
    }
    const book = bookIndex(part);
    if (book >= 0 && BOOKS[book][1] === 1) return { book, startChapter: 1, endChapter: 1, label: part };
    return null;
  });
  return passages.every(Boolean) ? passages : [];
}

/** Chapter marks for a label, e.g. "John 3-4" -> ["42:3", "42:4"]. */
export function expandReading(label) {
  return parseReading(label).flatMap((p) =>
    Array.from({ length: p.endChapter - p.startChapter + 1 }, (_, i) => `${p.book}:${p.startChapter + i}`));
}
