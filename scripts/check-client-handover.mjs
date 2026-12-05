#!/usr/bin/env node
// MACL-62: gate for ClickShades client handover comments.
// A handover comment must carry the three plain-English sections, at least one attached image or video,
// and no code words, so Matt can read it on his phone and check the work himself.
// Runs on plain Node 22, no install, no browser, no network beyond the Hypertask API.
//
// Usage:
//   node scripts/check-client-handover.mjs MACL-62          // check a real ticket, exit 1 with fix steps
//   node scripts/check-client-handover.mjs --self-test      // prove the checker still fails broken handovers
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SECTIONS = ['What Matt asked', 'What we did', 'What Matt does'];

// Words Matt should never have to read in a handover. Engineering words only, so plain English passes.
const JARGON =
  /\b(liquid|mjs|dataset|DOMContentLoaded|querySelector|querySelectorAll|stderr|stdout|regex|webhook|graphql|playwright|ffmpeg|refactor|refactored|linter|npm|node_modules|pull request)\b/gi;

const bodyOf = (c) => c?.commentText || c?.text || '';
const hasSection = (c, name) => new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(bodyOf(c));
const visualProof = (c) =>
  (Array.isArray(c?.attachments) ? c.attachments : []).filter((a) => /^(image|video)\//i.test(a?.fileType || ''));

// Pure function: the whole rule lives here, so --self-test exercises exactly what a real ticket hits.
export function validateHandoverComments(comments) {
  const list = Array.isArray(comments) ? comments : [];
  const errors = [];

  const handovers = list.filter((c) => SECTIONS.every((s) => hasSection(c, s)));
  if (handovers.length === 0) {
    const seen = new Set(list.flatMap((c) => SECTIONS.filter((s) => hasSection(c, s))));
    const missing = SECTIONS.filter((s) => !seen.has(s));
    errors.push(
      `Missing the plain-English handover comment with ${SECTIONS.map((s) => `"${s}"`).join(', ')}` +
        (missing.length === SECTIONS.length
          ? '. Post one comment that answers all three in Matt words.'
          : ` (missing ${missing.map((s) => `"${s}"`).join(', ')}).`)
    );
  }

  // Judge the handovers themselves when they exist, otherwise the closest thing the ticket has.
  const targets = handovers.length ? handovers : list;
  const files = targets.flatMap(visualProof).map((a) => a.fileName).filter(Boolean);
  if (files.length === 0) {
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

const PLAIN_HANDOVER = `What Matt asked
Customers cannot tell which car makes we stock, so they give up and leave.

What we did
We added a Shop by Make page with one card per brand, a photo of the brand and a link to that brand's shades. Chery, GWM, Suzuki and Tesla are on it too.

What Matt does
Open Shop by Make on the preview link and tap a few brands. Every card should show its photo and open the right shades.`;

const SELF_TEST_CASES = [
  {
    name: 'text-only past-style comment fails on the missing handover sections',
    comments: [{ commentText: 'Fixed the Liquid template, the search page works again.' }],
    expect: { ok: false, includes: ['Missing the plain-English handover'] },
  },
  {
    name: 'handover with no attached image or video fails',
    comments: [{ commentText: PLAIN_HANDOVER }],
    expect: { ok: false, includes: ['Missing visual proof'] },
  },
  {
    name: 'handover that uses a code word fails',
    comments: [
      {
        commentText: `${PLAIN_HANDOVER}\n\nThe querySelector on the make card was wrong, so I fixed it.`,
        attachments: [{ fileName: 'shop-by-make.png', fileType: 'image/png' }],
      },
    ],
    expect: { ok: false, includes: ['Code word "querySelector"'] },
  },
  {
    name: 'complete plain-English handover with a walkthrough video passes',
    comments: [
      {
        commentText: PLAIN_HANDOVER,
        attachments: [{ fileName: 'shop-by-make-walkthrough.mp4', fileType: 'video/mp4' }],
      },
    ],
    expect: { ok: true },
  },
];

export function runSelfTest() {
  let failures = 0;
  for (const testCase of SELF_TEST_CASES) {
    const result = validateHandoverComments(testCase.comments);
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

function fetchComments(ticket) {
  const cli = path.join(os.homedir(), '.local/bin/hypertask');
  const tokenFile = path.join(
    os.homedir(),
    '.config/hypertask-agents/credentials/sessions/matt-clickshades-agent-token'
  );
  if (!fs.existsSync(cli)) throw new Error(`Hypertask CLI not found at ${cli}`);
  if (!fs.existsSync(tokenFile)) throw new Error(`No Hypertask agent token at ${tokenFile}. Log the clickshades agent in first.`);
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  const raw = execFileSync(cli, ['comment', 'list', ticket], {
    env: { ...process.env, HYPERTASKS_JWT_TOKEN: token },
    encoding: 'utf8',
  });
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed.comments) ? parsed.comments : [];
}

function main(argv) {
  if (argv.includes('--self-test')) return runSelfTest() ? 0 : 1;

  const ticket = argv.find((a) => !a.startsWith('-'));
  if (!ticket) {
    console.error('Usage: check-client-handover.mjs <MACL-NN> | --self-test');
    return 2;
  }

  let comments;
  try {
    comments = fetchComments(ticket);
  } catch (e) {
    console.error(`Cannot read the comments on ${ticket}: ${String(e.message).split('\n')[0]}`);
    return 2;
  }

  const result = validateHandoverComments(comments);
  if (!result.ok) {
    console.log(`FAIL ${ticket}:`);
    for (const e of result.errors) console.log(`  - ${e}`);
    return 1;
  }
  console.log(`PASS ${ticket}: plain-English handover with visual proof (${result.files.join(', ')})`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
