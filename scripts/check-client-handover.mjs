#!/usr/bin/env node
// MACL-62: gate for ClickShades client handover comments.
// A handover comment must carry the three plain-English sections, at least one attached image or video,
// and no code words, so Matt can read it on his phone and check the work himself.
// The ticket itself must also have a simple plain-English Job title (8 words max, zero code words),
// and any parent Job it belongs to must follow the same rule.
// Runs on plain Node 22, no install, no browser, no network beyond the Hypertask API.
//
// Usage:
//   node scripts/check-client-handover.mjs MACL-62          // check a real ticket, exit 1 with fix steps
//   node scripts/check-client-handover.mjs --self-test      // prove the checker still fails broken handovers
// A ticket passes only when it also carries logged time in both places: hours in docs/time-log.tsv and
// time on Hypertask's own ticket timer.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SECTIONS = ['What Matt asked', 'What we did', 'What Matt does'];
export const MAX_TITLE_WORDS = 8;

// Valentin's rule: a job that is not on the time log was not done. Both paths are required, hours in the
// repo file and time on the ticket's own Hypertask timer, so the Clickshades Time Tracker sheet and the
// ticket agree on what the job cost.
export const TIME_LOG_PATH = 'docs/time-log.tsv';
export const TIME_LOG_COLUMNS = ['month', 'date', 'ticket', 'hours', 'rate_usd', 'status', 'summary'];
const TIME_LOG_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'time-log.tsv');

// Words Matt should never have to read in a handover or ticket title. Engineering words only, so plain English passes.
const JARGON =
  /\b(liquid|mjs|dataset|DOMContentLoaded|querySelector|querySelectorAll|stderr|stdout|regex|webhook|graphql|playwright|ffmpeg|refactor|refactored|linter|npm|node_modules|pull request)\b/gi;
const TITLE_JARGON =
  /\b(Theme Customizer|JSON-LD|liquid|mjs|snippet|schema|endpoint|dataset|querySelector|regex|webhook|graphql|playwright|ffmpeg|refactor|refactored|linter|npm|pull request)\b/gi;

const countWords = (text) => String(text || '').trim().split(/\s+/).filter(Boolean).length;

// Pure function: every ClickShades Job and sub-ticket uses a simple plain-English title (8 words max, no code words).
export function validateJobTitle(ticket, task) {
  const title = String(task?.title || '').trim();
  const parentTicket = task?.parent_task?.ticketNumber ? String(task.parent_task.ticketNumber).trim() : '';
  const parentTitle = task?.parent_task?.title ? String(task.parent_task.title).trim() : '';
  const errors = [];

  const checkOne = (ref, label, text) => {
    if (!text) {
      errors.push(`${label} ${ref} has an empty title. Fix: hypertask task update ${ref} --title "<short plain title>"`);
      return;
    }
    const words = countWords(text);
    if (words > MAX_TITLE_WORDS) {
      errors.push(
        `${label} ${ref} title has ${words} words (max ${MAX_TITLE_WORDS}): "${text}". ` +
          `Fix: hypertask task update ${ref} --title "<short plain title>"`
      );
    }
    for (const word of new Set(text.match(TITLE_JARGON) || [])) {
      errors.push(
        `Code word "${word}" in ${label.toLowerCase()} ${ref} title "${text}". ` +
          `Use Matt's words instead: hypertask task update ${ref} --title "<short plain title>"`
      );
    }
  };

  checkOne(ticket, 'Ticket', title);
  if (parentTicket || parentTitle) checkOne(parentTicket || 'parent', 'Parent job', parentTitle);

  return { ok: errors.length === 0, title, parentTicket, parentTitle, errors };
}

const bodyOf = (c) => c?.commentText || c?.text || '';

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Whitespace and zero-width codepoints carry no meaning for Matt, so a section holding only these is empty.
const BLANK_CODEPOINTS = /[\s\u00a0\u200b-\u200d\ufeff]/g;
const meaningfulText = (text) => String(text || '').replace(BLANK_CODEPOINTS, '');

// HTML entities can hide blank content as &#160; or &#xa0;, so decode every numeric entity and every
// whitespace entity to the character it stands for before anyone reads it as text.
const codepoint = (code) =>
  Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
const decodeEntities = (text) =>
  String(text || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => codepoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => codepoint(parseInt(dec, 10)))
    .replace(/&(nbsp|ensp|emsp|thinsp);/gi, ' ')
    .replace(/&(zwnj|zwj);/gi, '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");

// Hypertask stores comments as HTML (<h3>heading</h3><p>text</p>), so flatten tags to lines first.
const stripHtml = (text) =>
  decodeEntities(
    String(text || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|h[1-6]|div|li|ul|ol|tr|blockquote)>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
  );

// Matches a heading only at the start of a line (after markdown or HTML leftovers), so prose that
// happens to say "what we did" mid-sentence is not mistaken for a section.
const HEADING_LINE = new RegExp(`^(${SECTIONS.map(escapeRe).join('|')})(?![a-z0-9])`, 'i');

// A heading line carries its details after the heading itself, so return only that remainder. A bare
// heading, including a repeated copy of one, leaves nothing behind and cannot pass as detail.
const afterHeading = (line) => {
  const match = line.match(HEADING_LINE);
  if (!match) return line;
  const name = SECTIONS.find((s) => s.toLowerCase() === match[1].toLowerCase());
  if (!name) return line;
  return line.slice(match[1].length).replace(/^[\s:.\-]+/, '').trim();
};

// Splits a handover comment into its three sections and the text under each one.
function handoverSections(comment) {
  const lines = stripHtml(bodyOf(comment)).split('\n');
  const marks = [];
  lines.forEach((raw, i) => {
    const line = raw.replace(/^[\s>#*_-]+/, '').replace(/[\s*_]+$/, '');
    const match = line.match(HEADING_LINE);
    if (!match) return;
    const name = SECTIONS.find((s) => s.toLowerCase() === match[1].toLowerCase());
    if (!name || marks.some((m) => m.name === name)) return;
    marks.push({ name, line: i, rest: afterHeading(line) });
  });

  const sections = new Map();
  marks.forEach((mark, idx) => {
    const stop = idx + 1 < marks.length ? marks[idx + 1].line : lines.length;
    const body = [mark.rest, ...lines.slice(mark.line + 1, stop)]
      .map((l) => afterHeading(l.replace(/^[\s>*#_-]+/, '').trim()))
      .filter(Boolean)
      .join('\n');
    sections.set(mark.name, body);
  });
  return { text: lines.join('\n'), sections };
}

const VISUAL_EXT = /\.(png|jpe?g|webp|gif|mp4|webm|mov|m4v)$/i;

// Hypertask stores real MP4s as application/octet-stream, so fall back to the file name.
const isVisualAttachment = (a) =>
  /^(image|video)\//i.test(a?.fileType || '') ||
  ((!a?.fileType || /^application\/octet-stream$/i.test(a.fileType)) && VISUAL_EXT.test(a?.fileName || ''));

const visualProof = (c) =>
  (Array.isArray(c?.attachments) ? c.attachments : []).filter(isVisualAttachment);

// Pure function: the whole rule lives here, so --self-test exercises exactly what a real ticket hits.
export function validateHandoverComments(comments) {
  const list = Array.isArray(comments) ? comments : [];
  const errors = [];

  const parsed = list.map((c) => ({ comment: c, sections: handoverSections(c).sections }));
  const handovers = parsed.filter((p) => SECTIONS.every((s) => p.sections.has(s)));
  if (handovers.length === 0) {
    const seen = new Set(parsed.flatMap((p) => SECTIONS.filter((s) => p.sections.has(s))));
    const missing = SECTIONS.filter((s) => !seen.has(s));
    errors.push(
      `Missing the plain-English handover comment with ${SECTIONS.map((s) => `"${s}"`).join(', ')}` +
        (missing.length === SECTIONS.length
          ? '. Post one comment that answers all three in Matt words.'
          : ` (missing ${missing.map((s) => `"${s}"`).join(', ')}).`)
    );
  }

  // A heading with nothing under it is not a handover, so name every empty section.
  for (const handover of handovers) {
    for (const section of SECTIONS) {
      if (!/[a-z0-9]/i.test(meaningfulText(handover.sections.get(section)))) {
        errors.push(`Handover section "${section}" is empty. Add plain-English details under each heading.`);
      }
    }
  }

  // Judge the handovers themselves when they exist, otherwise the closest thing the ticket has.
  const targets = handovers.length ? handovers.map((h) => h.comment) : list;
  const files = targets.flatMap(visualProof).map((a) => a.fileName).filter(Boolean);
  // Each handover stands on its own proof, so an older handover's video cannot cover a newer one.
  const lacksProof = handovers.length ? handovers.some((h) => visualProof(h.comment).length === 0) : files.length === 0;
  if (lacksProof) {
    errors.push(
      'Missing visual proof. Attach a screenshot or a short walkthrough video to the handover comment: ' +
        'hypertask comment add <MACL-NN> --attach "<shot.png|handover.mp4>"'
    );
  }

  for (const c of targets) {
    for (const word of new Set(bodyOf(c).match(JARGON) || [])) {
      errors.push(
        `Code word "${word}" in the handover. Say what Matt sees instead, for example "the car make page" or "the buy button".`
      );
    }
  }

  return { ok: errors.length === 0, errors, files: [...new Set(files)] };
}

// Pure function: every ticket handed over carries logged time in docs/time-log.tsv and on Hypertask's timer.
export function validateTimeLog(ticket, tsvText, htTimeSeconds = 0) {
  const wanted = String(ticket || '').trim().toUpperCase();
  const rows = String(tsvText || '')
    .split('\n')
    .map((line) => line.replace(/\r$/, '').trim())
    .filter(Boolean)
    .map((line) => line.split('\t'));
  const header = rows.length ? rows[0].map((c) => c.trim()) : [];
  const ticketAt = header.indexOf('ticket');
  const hoursAt = header.indexOf('hours');

  if (ticketAt < 0 || hoursAt < 0) {
    return {
      ok: false,
      hours: 0,
      htSeconds: 0,
      errors: [`${TIME_LOG_PATH} needs the header ${TIME_LOG_COLUMNS.join(' / ')} (tab separated), so every job can be costed.`],
    };
  }

  const hours = rows
    .slice(1)
    .filter((row) => String(row[ticketAt] || '').trim().toUpperCase() === wanted)
    .reduce((sum, row) => sum + (Number(String(row[hoursAt] || '').trim()) || 0), 0);
  const htSeconds = Number(htTimeSeconds) > 0 ? Number(htTimeSeconds) : 0;

  const errors = [];
  if (hours <= 0) {
    errors.push(
      `No time logged for ${ticket} in ${TIME_LOG_PATH}. Add a row with more than 0 hours, so the job reaches the Clickshades Time Tracker sheet.`
    );
  }
  if (htSeconds <= 0) {
    errors.push(
      `No time on the Hypertask timer for ${ticket}. Log it there too: hypertask time log ${ticket} <minutes> --note "..."`
    );
  }

  return { ok: errors.length === 0, hours, htSeconds, errors };
}

const PLAIN_HANDOVER = `What Matt asked
Customers cannot tell which car makes we stock, so they give up and leave.

What we did
We added a Shop by Make page with one card per brand, a photo of the brand and a link to that brand's shades. Chery, GWM, Suzuki and Tesla are on it too.

What Matt does
Open Shop by Make on the preview link and tap a few brands. Every card should show its photo and open the right shades.`;

const TIME_LOG_HEADER = TIME_LOG_COLUMNS.join('\t');

const timeLogCase = (name, ticket, tsv, htSeconds, expect) => ({
  name,
  run: () => validateTimeLog(ticket, tsv, htSeconds),
  expect,
});

const TIME_LOG_CASES = [
  timeLogCase(
    'a ticket with no time anywhere fails, naming the time log and the tracker sheet',
    'MACL-62',
    `${TIME_LOG_HEADER}\n`,
    0,
    { ok: false, includes: ['No time logged for MACL-62', TIME_LOG_PATH, 'Clickshades Time Tracker', 'hypertask time log MACL-62'] }
  ),
  timeLogCase(
    'hours in docs/time-log.tsv alone fail, naming the hypertask time log fix',
    'MACL-55',
    `${TIME_LOG_HEADER}\n2026-12\t2026-12-04\tMACL-55\t2.5\t100\tunbilled\tShop by Make\n`,
    0,
    { ok: false, includes: ['No time on the Hypertask timer for MACL-55', 'hypertask time log MACL-55'] }
  ),
  timeLogCase(
    'Hypertask timer time alone fails, naming the docs/time-log.tsv fix',
    'MACL-62',
    `${TIME_LOG_HEADER}\n`,
    900,
    { ok: false, includes: [`No time logged for MACL-62 in ${TIME_LOG_PATH}`, 'Clickshades Time Tracker'] }
  ),
  timeLogCase(
    'a ticket logged in docs/time-log.tsv and on the Hypertask timer passes',
    'MACL-62',
    `${TIME_LOG_HEADER}\n2026-12\t2026-12-05\tMACL-62\t0.75\t100\tunbilled\tQA walkthrough\n`,
    900,
    { ok: true }
  ),
  timeLogCase(
    'a time-log row with 0 hours does not count as logged time',
    'MACL-37',
    `${TIME_LOG_HEADER}\n2026-11\t2026-11-30\tMACL-37\t0\t1000\tbilled\tPhase 1\n`,
    0,
    { ok: false, includes: ['No time logged for MACL-37'] }
  ),
  timeLogCase(
    'a time log without the hours column fails with the required header',
    'MACL-62',
    'month\tdate\tticket\n',
    0,
    { ok: false, includes: [TIME_LOG_PATH, 'month / date / ticket / hours'] }
  ),
];

const JOB_TITLE_CASES = [
  {
    name: 'real past sprawling MACL-55 title (16 words + Theme Customizer) fails with update fix',
    run: () =>
      validateJobTitle('MACL-55', {
        title: 'Make Shop by Make editable in Theme Customizer and add missing makes (Chery, GWM, Suzuki, Tesla)',
      }),
    expect: {
      ok: false,
      includes: ['16 words (max 8)', 'Code word "Theme Customizer"', 'hypertask task update MACL-55 --title'],
    },
  },
  {
    name: 'real past wordy MACL-1 title (11 words) fails with update fix',
    run: () =>
      validateJobTitle('MACL-1', {
        title: 'Matt can set up wiper variants himself, with a simple how-to',
      }),
    expect: {
      ok: false,
      includes: ['11 words (max 8)', 'hypertask task update MACL-1 --title'],
    },
  },
  {
    name: 'sub-ticket under a wordy parent Job fails naming the parent fix',
    run: () =>
      validateJobTitle('MACL-58', {
        title: 'Scrape Uniwiper cars, sizes, and photos',
        parent_task: {
          ticketNumber: 'MACL-61',
          title: 'Build the entire brand new standalone Ezyfit wiper-only Shopify site for Matt',
        },
      }),
    expect: {
      ok: false,
      includes: ['Parent job MACL-61 title has 12 words (max 8)', 'hypertask task update MACL-61 --title'],
    },
  },
  {
    name: 'simple sub-ticket under simple parent Job (MACL-58 -> MACL-61) passes',
    run: () =>
      validateJobTitle('MACL-58', {
        title: 'Scrape Uniwiper cars, sizes, and photos',
        parent_task: {
          ticketNumber: 'MACL-61',
          title: 'New Ezyfit wiper-only site',
        },
      }),
    expect: { ok: true },
  },
];

const SELF_TEST_CASES = [
  {
    name: 'text-only past-style comment fails on the missing handover sections',
    run: () => validateHandoverComments([{ commentText: 'Fixed the Liquid template, the search page works again.' }]),
    expect: { ok: false, includes: ['Missing the plain-English handover'] },
  },
  {
    name: 'handover with no attached image or video fails',
    run: () => validateHandoverComments([{ commentText: PLAIN_HANDOVER }]),
    expect: { ok: false, includes: ['Missing visual proof'] },
  },
  {
    name: 'handover that uses a code word fails',
    run: () =>
      validateHandoverComments([
        {
          commentText: `${PLAIN_HANDOVER}\n\nThe querySelector on the make card was wrong, so I fixed it.`,
          attachments: [{ fileName: 'shop-by-make.png', fileType: 'image/png' }],
        },
      ]),
    expect: { ok: false, includes: ['Code word "querySelector"'] },
  },
  {
    name: 'complete plain-English handover with a walkthrough video passes',
    run: () =>
      validateHandoverComments([
        {
          commentText: PLAIN_HANDOVER,
          attachments: [{ fileName: 'shop-by-make-walkthrough.mp4', fileType: 'video/mp4' }],
        },
      ]),
    expect: { ok: true },
  },
  {
    name: 'MP4 attached by Hypertask as application/octet-stream counts as visual proof',
    run: () =>
      validateHandoverComments([
        {
          commentText: PLAIN_HANDOVER,
          attachments: [{ fileName: 'H10-shop-by-make-390.mp4', fileType: 'application/octet-stream' }],
        },
      ]),
    expect: { ok: true },
  },
  {
    name: 'TXT attached as application/octet-stream is not visual proof',
    run: () =>
      validateHandoverComments([
        {
          commentText: PLAIN_HANDOVER,
          attachments: [{ fileName: 'notes.txt', fileType: 'application/octet-stream' }],
        },
      ]),
    expect: { ok: false, includes: ['Missing visual proof'] },
  },
  {
    name: 'handover with headings but no text under them fails naming every empty section',
    run: () =>
      validateHandoverComments([
        {
          commentText: 'What Matt asked\n\nWhat we did\n\nWhat Matt does',
          attachments: [{ fileName: 'proof.mp4', fileType: 'video/mp4' }],
        },
      ]),
    expect: {
      ok: false,
      includes: [
        'Handover section "What Matt asked" is empty',
        'Handover section "What we did" is empty',
        'Handover section "What Matt does" is empty',
      ],
    },
  },
  {
    name: 'HTML headings whose only text is a numeric non-breaking space fail naming every empty section',
    run: () =>
      validateHandoverComments([
        {
          commentText: SECTIONS.map((s) => `<h3>${s}</h3><p>&#160;</p>`).join(''),
          attachments: [{ fileName: 'proof.mp4', fileType: 'video/mp4' }],
        },
      ]),
    expect: {
      ok: false,
      includes: SECTIONS.map((s) => `Handover section "${s}" is empty`),
    },
  },
  {
    name: 'bare repeated headings with nothing under them fail naming every empty section',
    run: () =>
      validateHandoverComments([
        {
          commentText: SECTIONS.map((s) => s + '\n' + s + '\n').join('\n'),
          attachments: [{ fileName: 'proof.mp4', fileType: 'video/mp4' }],
        },
      ]),
    expect: {
      ok: false,
      includes: SECTIONS.map((s) => `Handover section "${s}" is empty`),
    },
  },
  {
    name: 'an older handover video does not cover a newer handover with no attachment',
    run: () =>
      validateHandoverComments([
        {
          commentText: PLAIN_HANDOVER,
          attachments: [{ fileName: 'proof.mp4', fileType: 'video/mp4' }],
        },
        { commentText: PLAIN_HANDOVER },
      ]),
    expect: { ok: false, includes: ['Missing visual proof'] },
  },
  {
    name: 'Hypertask HTML handover with text under each heading and an octet-stream MP4 passes',
    run: () =>
      validateHandoverComments([
        {
          commentText:
            '<h3>What Matt asked</h3><p>Customers need brand links.</p>' +
            '<h3>What we did</h3><p>Added Shop by Make.</p>' +
            '<h3>What Matt does</h3><p>Tap a brand card.</p>',
          attachments: [{ fileName: 'H10-shop-by-make-390.mp4', fileType: 'application/octet-stream' }],
        },
      ]),
    expect: { ok: true },
  },
  ...TIME_LOG_CASES,
  ...JOB_TITLE_CASES,
];

export function runSelfTest() {
  let failures = 0;
  for (const testCase of SELF_TEST_CASES) {
    const result = testCase.run();
    const problems = [];
    if (result.ok !== testCase.expect.ok) problems.push(`expected ok=${testCase.expect.ok}, got ${result.ok}`);
    for (const wanted of testCase.expect.includes || []) {
      if (!result.errors.some((e) => e.includes(wanted))) problems.push(`expected error containing "${wanted}"`);
    }
    if (problems.length) {
      failures++;
      console.log(`FAIL  ${testCase.name}`);
      for (const p of problems) console.log(`        ${p}`);
      console.log(`        got: ${JSON.stringify(result.errors)}`);
    } else {
      console.log(`PASS  ${testCase.name}`);
    }
  }
  console.log(`\n${SELF_TEST_CASES.length - failures}/${SELF_TEST_CASES.length} self-test cases pass`);
  return failures === 0;
}

// One place for the CLI and the agent token, so task, comment, and timer reads never drift apart.
function hypertaskSession() {
  const cli = path.join(os.homedir(), '.local/bin/hypertask');
  const sessionsDir = path.join(os.homedir(), '.config/hypertask-agents/credentials/sessions');
  const candidates = [
    path.join(sessionsDir, 'clickshades-dev-agent-token'),
    path.join(sessionsDir, 'matt-clickshades-agent-token'),
  ];
  const tokenFile = candidates.find((p) => fs.existsSync(p));
  if (!fs.existsSync(cli)) throw new Error(`Hypertask CLI not found at ${cli}`);
  if (!tokenFile) throw new Error(`No Hypertask agent token at ${candidates[0]}. Log the Clickshades Dev agent in first.`);
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  return { cli, env: { ...process.env, HYPERTASKS_JWT_TOKEN: token } };
}

function fetchTask(ticket) {
  const { cli, env } = hypertaskSession();
  const raw = execFileSync(cli, ['task', 'get', ticket], { env, encoding: 'utf8' });
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed.tasks) ? parsed.tasks[0] : parsed.task || parsed;
}

function fetchComments(ticket) {
  const { cli, env } = hypertaskSession();
  const raw = execFileSync(cli, ['comment', 'list', ticket], { env, encoding: 'utf8' });
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed.comments) ? parsed.comments : [];
}

// Hypertask keeps its own timer on the ticket, so that path also counts as logged time.
function fetchHtTimeSeconds(ticket) {
  try {
    const { cli, env } = hypertaskSession();
    const raw = execFileSync(cli, ['--json', 'time', 'status', ticket], { env, encoding: 'utf8' });
    const parsed = JSON.parse(raw);
    return Number(parsed?.summary?.taskTotalSeconds ?? parsed?.taskTotalSeconds ?? 0) || 0;
  } catch (e) {
    console.log(`Could not read the Hypertask timer for ${ticket}: ${String(e.message).split('\n')[0]}`);
    return 0;
  }
}

function readTimeLog() {
  try {
    return fs.readFileSync(TIME_LOG_FILE, 'utf8');
  } catch (e) {
    return '';
  }
}

function main(argv) {
  if (argv.includes('--self-test')) return runSelfTest() ? 0 : 1;

  const ticket = argv.find((a) => !a.startsWith('-'));
  if (!ticket) {
    console.error('Usage: check-client-handover.mjs <MACL-NN> | --self-test');
    return 2;
  }

  let task;
  let comments;
  try {
    task = fetchTask(ticket);
    comments = fetchComments(ticket);
  } catch (e) {
    console.error(`Cannot read ${ticket} from Hypertask: ${String(e.message).split('\n')[0]}`);
    return 2;
  }

  const job = validateJobTitle(ticket, task);
  const result = validateHandoverComments(comments);
  const time = validateTimeLog(ticket, readTimeLog(), fetchHtTimeSeconds(ticket));
  const errors = [...job.errors, ...result.errors, ...time.errors];

  if (errors.length) {
    console.log(`FAIL ${ticket}:`);
    for (const e of errors) console.log(`  - ${e}`);
    return 1;
  }
  const jobLabel = job.parentTitle ? `"${job.parentTitle}" -> "${job.title}"` : `"${job.title}"`;
  console.log(`PASS ${ticket}: simple Job title (${jobLabel})`);
  console.log(`PASS ${ticket}: plain-English handover with visual proof (${result.files.join(', ')})`);
  console.log(
    `PASS ${ticket}: time logged (${time.hours} h in ${TIME_LOG_PATH}, ${Math.round(time.htSeconds / 60)} min on the Hypertask timer)`
  );
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
