# EZYFIT theme

Store details and deploy rules live in the ClickShades notes: ~/projects/clickshades-theme/CLAUDE.md (section "Store Details").

- Admin: Shopify Partners collaborator login; the link lives in the ClickShades notes, not here.
- Live theme 158330912924 (published live on 2026-12-05): never push or publish. Archived previous live theme 149894070428 is a backup: never push or publish either.
- Draft 158148984988. QA is a fresh unpublished theme named by `EZY_QA_THEME`; qa promotion refuses every live id.

## Standing rules

Every rule below names the check that enforces it and when that check runs.

| Rule | Enforced by |
| --- | --- |
| Live theme `158330912924` and archived previous live theme `149894070428` are never pushed to, published or checked by a gate | `.github/workflows/gates.yml` and `.github/workflows/shot.yml` step "Refuse the live themes" (runs on push to `main` and on manual dispatch, not on pull requests), plus `refuseLiveTheme` from `.claude/skills/verify-ezyfit/scripts/live-theme-guard.mjs` at the top of all nine `gates*.mjs` and of `shot.mjs`, and the same pair refused by `promote-qa.sh` and `push-draft.sh`, each exiting 2. `parity.mjs` is exempt because it changes nothing: a read-only plain-HTTP comparison against live that pushes and publishes nothing |
| Every theme change passes the browser QA gates on the draft theme before it ships | `gates.yml` only, on every push to `main` and on a manual `gh workflow run gates.yml -f theme_id=158148984988`; it never runs on a pull request, so the dispatch is a deliberate step before publishing. Evidence lands in the `gates-evidence-*` artifact |
| Shop by Make ships a phone and a desktop walkthrough video with every QA run | `gates-home.mjs` gates `H10-video-390` and `H10-video-1280` fail unless `H10-shop-by-make-390.webm` and `H10-shop-by-make-1280.webm` exist and are non-empty. `gates.yml` step "Convert walkthrough recordings to MP4 and require both handover videos" then exits 1 if ffmpeg is missing, a conversion fails, or either expected MP4 is missing or empty |
| Preorder labels, the cart drawer and the car-title parser keep their invariants | `.github/workflows/formal-verify.yml` on every pull request, push to `main` and dispatch, running `.claude/skills/formal-cart-preorder/scripts/check-invariants.mjs` and its `--self-test` |
| Every client handover comment is plain English with the three sections and visual proof (screenshot or video) | `scripts/check-client-handover.mjs <MACL-NN>`, run by hand before a ticket closes; `.github/workflows/formal-verify.yml` only runs its `--self-test` on pull requests, so no workflow reads a real ticket's comments |
| Work in simple-title Jobs as Matt sends them, with Hypertask sub-tickets (`--parent-task`) for bigger multi-step Jobs | `scripts/check-client-handover.mjs <MACL-NN>` fails any ticket or parent Job title over 8 words or containing engineering jargon (self-tested in `.github/workflows/formal-verify.yml` against real past bloated titles), and board 12322 playbook enforces `--parent-task` nesting |
| Every job is on the time log, in both places | `scripts/check-client-handover.mjs <MACL-NN>` requires more than 0 hours in `docs/time-log.tsv` **and** more than 0 seconds on the ticket's Hypertask timer (`hypertask time log <ticket> <minutes> --note "..."`), and exits 1 with a separate message naming each missing side; `.github/workflows/formal-verify.yml` self-tests that rule, including the TSV-only and Hypertask-only failures |
