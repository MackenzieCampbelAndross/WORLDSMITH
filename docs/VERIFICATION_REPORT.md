# Creston Labs verification report

Date: 2 December 2026. Environment: local (portal 127.0.0.1:3100, studio localhost:3000, engine 127.0.0.1:8002) against the production Supabase project. Test project: CLAUDE INTEGRATION TEST 001 (`52cea834-3101-4eb0-9d49-498a4f6c7646`), owned by a throwaway test client account.

Statuses: **VERIFIED** (observed working, with evidence), **IMPLEMENTED BUT NOT VERIFIED**, **BLOCKED** (needs an action outside the code).

## Client app

| Area | Status | Evidence |
|---|---|---|
| Sign-in session and role check | VERIFIED | `/api/ops/session` returns 200 with role `client`, `isStaff: false` for the test client. |
| Project page and status | VERIFIED | Shows "Quality Review" before publish and "Ready" after. Activity lists every worker run, including the failed first run. |
| World held back before publish | VERIFIED | World tab showed "Your world is being created" while the project was in quality inspection. |
| 3D viewer loads the published model | VERIFIED | `/share/ac37fee26add49c4` loads, `/api/w/...` returns 200, no viewer errors in the console. |
| First-person walk | VERIFIED | Spawned inside the ground floor. "Go to room" put the camera in first-floor Master Bed 2 (bed, nightstand, lamp and wall art visible). |
| Dollhouse | VERIFIED (after fix 9953869) | Before the fix, the first-floor roof hid the ground floor, so switching floors changed nothing. Now the ground floor shows on its own and the first floor stacks on top. |
| Floor switching and room list | VERIFIED | Ground floor lists 10 rooms; first floor lists 9, with names taken from the drawing. |
| Design Studio: place, move, rotate, replace, remove | VERIFIED | API sequence on first-floor Master Bed 1: add 200, move 200, rotate 200, replace armchair→plant 200, move outside the room 422 "outside Master Bed 1". UI showed the item after reload; UI Rotate and Remove both returned 200. |
| Finishes persist | VERIFIED | Wall finish "Scandi Light" saved (200) and shown after reload. |
| Prices are never invented | VERIFIED | Every product shows "Price pending"; `productPricingConfigured: false`; placement `price_status: unconfigured`. |
| Checkout refusal | VERIFIED | 409 "There is no issued quotation for this project yet"; earlier checks returned 401 without a sign-in and 404 for another client's project. |
| Ownership | VERIFIED | Interior and checkout return 404 for a project owned by someone else. |
| OTP sign-up and sign-in by email | IMPLEMENTED BUT NOT VERIFIED | I can't read the inbox; the test account was signed in through Supabase directly. |
| Multi-PDF upload | VERIFIED earlier | Project 001 was created with the two-storey drawing set. |
| Stripe payment | BLOCKED | No Stripe test keys are configured. |

## Ops app

| Area | Status | Evidence |
|---|---|---|
| Founder password set or reset by emailed code | VERIFIED by the founder | The founder signed in to `/ops` (commit 2f6ee85). |
| Approve with dimensions | VERIFIED | Saved 12.65 × 13.72 m, 2 floors. An invalid value is now refused with a 400 instead of being dropped silently (60f03eb). |
| Signed intake pull and replay protection | VERIFIED earlier | Unsigned, bad-signature, expired and replayed requests were each refused. |
| Publish | VERIFIED by the founder | Publish succeeded and the client saw "Ready". |
| Quotes and invoices | IMPLEMENTED BUT NOT VERIFIED | Needs a founder session; I can't sign in as the founder. |

## Reconstruction (worker run 1890d98a)

| Check | Status | Evidence |
|---|---|---|
| Worker claims, builds, reports | VERIFIED | QUALITY_INSPECTION after run; geometry, navigation and scale all pass; no errors. |
| Two storeys stacked | VERIFIED | GLB: ground floor y 0 to 2.8 m, first floor y 2.73 to 5.6 m. |
| Dimensions not invented | VERIFIED | Ground floor 12.32 × 14.05 m from the approved dimensions; first floor 12.19 × 14.19 m scaled to the approved building envelope, and recorded as such. |
| Room names | VERIFIED | Read from the PDF text layer (Pooja, Portico, Gym Room and so on). |
| Stairs | NOT RECONSTRUCTED | Treads come through as short wall pieces in the living room and entrance. Floors are changed with the floor switch. |
| First-floor "high roof" void | DEFECT | Modelled as a room with a floor. |
| Kitchen and dining | DEFECT | Merged into one room, labelled Dining and flagged. |
| Windows | DEFECT | Few were detected. |
| Doorways | WARNING | One ground-floor room has no detected doorway into it. |

## Tests

- Platform `npm test`: 33 of 33 pass. `tsc --noEmit` and eslint are clean on the changed viewer file.
- Engine: 349 pass on the gpu_venv interpreter before the last two engine commits; the affected suites (17 and 29 tests) pass after them.

## External blockers

1. **Stripe:** add test-mode keys to the portal environment before checkout can be exercised.
2. **Pricing:** set `PRICING_STATUS` only once the rate card is approved; until then quotes stay drafts.
3. **Vercel:** set the new `PRODUCTION_BACKEND_SECRET` and `SUPABASE_SERVICE_ROLE_KEY`, then redeploy.
4. **Old shared secret:** it is in the GitHub history, so treat it as leaked and never reuse it.
5. **Supabase redirect allowlist:** add the portal URLs if emailed links (not codes) are wanted.
6. **Next.js:** the dev server reports a security advisory for the installed version; plan an upgrade.
7. **"Test" project:** it is approved at 2 × 10 m, 1 floor (the client's entry) and is still queued. Correct it in `/ops` before a worker processes it.
