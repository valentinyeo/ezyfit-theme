# EZYFIT theme

Store details and deploy rules live in the ClickShades notes: ~/projects/clickshades-theme/CLAUDE.md (section "Store Details").

- Admin: Shopify Partners collaborator login; the link lives in the ClickShades notes, not here.
- Live theme 149894070428: never push or publish. Draft 158148984988, QA 158330912924.

## Standing rules

Every rule below has a script or workflow that enforces it. If a rule has no enforcement, it is not a rule.

| Rule | Enforced by |
| --- | --- |
| Live theme `149894070428` is never pushed to, published or checked by a gate | `gates.yml` step "Refuse the live theme", plus the live theme guard at the top of every `.claude/skills/verify-ezyfit/scripts/gates*.mjs` |
| Every theme change passes the browser QA gates on the draft theme before it ships | `.github/workflows/gates.yml` running `.claude/skills/verify-ezyfit/scripts/gates*.mjs`; evidence and walkthrough MP4s land in the `gates-evidence-*` artifact |
| Shop by Make ships a phone and a desktop walkthrough video with every QA run | `gates-home.mjs` gate `H10` records `H10-shop-by-make-390.webm` and `H10-shop-by-make-1280.webm`, `gates.yml` converts them to MP4 inside `_preview/evidence/` |
| Preorder labels, the cart drawer and the car-title parser keep their invariants | `.github/workflows/formal-verify.yml` running `.claude/skills/formal-cart-preorder/scripts/check-invariants.mjs` and its `--self-test` |
| Every client handover comment is plain English with the three sections and visual proof (screenshot or video) | `scripts/check-client-handover.mjs`, self-tested on every run by `.github/workflows/formal-verify.yml` |
