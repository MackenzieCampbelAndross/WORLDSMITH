# Creston Labs: local testing manual

Follow these steps in order. Each step says what you should see. If a step does not match, note the step number and what you saw.

## How it fits together

Creston Labs has two sides.

- **The website** is the client side: the homepage, client sign-in and the client dashboard. Clients never see anything else.
- **The backend** runs on the founder's machine: the admin dashboard, plus the engine and the worker that build the 3D models. The founder only ever opens the admin dashboard; the engine and the worker work behind it.

### Before

```
 CLIENT                     WEBSITE :3100                  FOUNDER
 submits drawings  ───────► project "Submitted"
                                                           opens website /ops, approves
                                                           opens studio :3000/requests
                                                           presses "Pull from portal"  ──► engine :8002 copies drawings
                                                           presses "Pull" again after approving
                                                           presses Build (or starts the worker by hand with -Worker)
                                                           goes back to website /ops for QA and Publish
 sees the 3D world ◄──────── published
```

Three addresses to keep open (website /ops, studio, engine), two manual pulls, and the worker off unless started separately.

### After

```
 CLIENT                     WEBSITE                        BACKEND (founder's machine)
 submits drawings  ───────► project "Submitted"  ─────────► engine copies the drawings by itself (every 20 s)
                                                            ADMIN DASHBOARD :3000
                                                              1. project appears under Projects
                                                              2. founder checks drawings, approves
                                                              3. worker builds the model by itself
                                                              4. founder checks the model, publishes
 sees the 3D world ◄──────── published  ◄──────────────────
```

Two addresses: the website for clients, and the admin dashboard for the founder. One command starts everything. No "Pull" button to remember: approvals and new submissions travel on their own. The model editor (scale confirmation, room types, building by hand) is still there, one click from each project, for the cases that need it.

What did not change: every call from the backend to the website is still signed with the shared secret, a timestamp and a single-use nonce; only a founder or staff account can use the admin dashboard, because the website checks the role on every admin request; nothing is built before the founder approves it, and nothing reaches the client before the founder publishes it; each client still sees only their own projects.

## 1. Start everything

Open PowerShell in `D:\Mac\project\WorldSmith` and run:

```powershell
npm run up
```

This starts, in order: the engine, the website and the admin dashboard, then the worker. It waits for each one to answer, checks that the website and the engine share the same signing secret (without printing it), and checks that the engine is fetching new submissions by itself. It ends with "Creston Labs is up. Two addresses to use".

If the website is already deployed and you only want the backend on this machine:

```powershell
npm run up -- -WebsiteUrl https://your-deployed-website
```

Add `-NoWorker` to start without the worker (for example to build by hand in the model editor).

To stop everything:

```powershell
npm run down
```

If something from an older start is still running, run `npm run down` first, then `npm run up`.

Logs are in the `logs\` folder: `engine-8002.log`, `website-3100.log`, `admin-3000.log` and `worker.log`.

The engine's `.env` (in `propertyai\floor_plan_reconstruction`) needs `CRESTION_PORTAL_URL` set to the website address and the same `PRODUCTION_BACKEND_SECRET` as the website. `INTAKE_AUTO_SYNC_SECONDS` changes how often it fetches (default 20; 0 turns the automatic fetch off).

## 2. Addresses

| Who | What | Address |
|---|---|---|
| Clients | Website | http://127.0.0.1:3100 |
| Founder | Admin dashboard | http://localhost:3000 |

`http://127.0.0.1:3100/ops` now forwards to the admin dashboard, so old bookmarks still work. The engine (http://127.0.0.1:8002/health) is internal; you only need it when something is wrong.

## 3. Client test account

Sign up at http://127.0.0.1:3100 with an email address you can read. The website emails you a one-time code. Enter it, and the dashboard opens.

## 4. Founder sign-in

Open http://localhost:3000 and sign in as `crestionlabs@gmail.com`. You land on **Projects**. If you see "Founder or staff role required", that account has no founder role. Run this once in the Supabase SQL editor:

```sql
update public.profiles set role = 'founder' where email = 'crestionlabs@gmail.com';
```

"Forgot your password, or never set one?" on the sign-in screen emails a code and lets you set one.

Under the page title, a line says when drawings were last synced to this machine, for example "Drawings synced to this machine Just now, every 20 s". If it says the engine is not reachable or shows a sync problem, fix that first (see step 1).

## 5. Create a project (as the client)

On the website, go to Projects, then New project. Enter a name, the building type, the number of floors, and the overall width and length if you know them.

## 6. Upload drawings

Add one PDF per floor as "Floor plan". Several files can be added at once. Submit. The project shows "Plan Received", and the activity tab lists the upload.

## 7. The submission reaches the admin dashboard

Without pressing anything, the project appears under **Projects** in the admin dashboard within about 10 seconds, marked "Pending Review". Open it with **Inspect**. Each drawing has an Open Document link that shows the original PDF.

Within about 20 seconds, the "Model editor (optional)" box on the same page says "Drawings on this machine: ready". That means the engine has its own copy of the drawings. Nothing can be built yet.

## 8. Approve (as the founder)

On the project page, check the drawings and confirm the overall dimensions. Take these from the drawing, not from the client's form. For example, the test drawings state 41'-6" × 45', which is 12.65 m × 13.72 m. Choose the finish package and press **Approve for PropertyAI Worker**. You can also add notes, reject the submission or request revisions here.

## 9. The worker builds it

With the worker running (the default), it picks the approved project up within about 10 seconds. On the project page, section 3 moves through Claimed, Processing and Completed, with a progress percentage and the worker's log lines. Errors appear there with the stage that failed. The worker's own output is also in `logs\worker.log`.

To process the queue once by hand instead (after starting with `-NoWorker`):

```powershell
cd propertyai\floor_plan_reconstruction; .\gpu_venv\Scripts\python.exe worker.py --once --portal-url http://127.0.0.1:3100
```

## 10. When the drawing needs help: the model editor

Most projects do not need this. Use it when the build stops at "Needs scale confirmation" (the drawing has no usable dimension; the engine asks for a known length and does not guess), when room types need fixing, or to build by hand.

On the project page press **Open in model editor**. The submission opens with its drawings. The approval you gave in step 8 is already there (it arrives on its own within about 20 seconds), so **Build this plan** is enabled. **Check now** fetches immediately instead of waiting.

At the room-type step, rooms whose label is printed in a PDF drawing are named from that label, for example "Master Bed 1" or "Toilet 2". Each one shows the drawing's stated size next to the measured size. A room is flagged when the two differ by more than 15%, or when two labels fall inside one detected room, which means a wall was missed.

Then check the model in dollhouse view, first-person view, room by room, and floor by floor.

## 11. QA (founder)

Back on the project page in the admin dashboard, section 4 shows the staged model. Drag to orbit, scroll to zoom. Compare it with the drawings: the footprint, the walls, the rooms, the doors and windows, the number of storeys, and the stairs. Record what you checked in QA Inspection Notes. Do not publish a model with wrong dimensions.

## 12. Publish

Press **Approve & Publish**. The client's project page on the website changes to show the 3D world. **Fail QA & Return to Client** and **Re-queue Worker** are next to it.

## 13. Client access

As the client, on the website, open the project and then World. The model loads. Another client cannot see this project, because the website answers "Project not found".

## 14. Furniture (Design Studio)

On the website, open Project, then Design. Add an item to a room, then move it, rotate it, replace it and remove it. Reload the page: your changes are still there. An item that overlaps a wall or another item is refused with a reason.

## 15. Finishes

In Design, choose a finish for each surface. Reload the page: the choice is kept.

## 16. Quote and invoice

In the admin dashboard, open the project and press **Issue quotation** in the Commercial box. While the commercial rates are not approved, the quote is saved as a **draft**, marked "not payable". This is expected. Rates are approved only when the founder sets `PRICING_STATUS=approved` after agreeing real prices in `src/lib/pricing.ts`.

## 17. Checkout

As the client, the Pay button refuses payment while there is no payable quote. The message reads "There is no issued quotation…" or "This quotation is not yet payable…". Payment through Stripe works only when `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are set to **test-mode** keys. Use Stripe's test card 4242 4242 4242 4242. Never use a real card.

## 18. Clean up

Archive test submissions in the model editor with **Archive request**. Delete any test client accounts in Supabase, under Authentication, then Users.
