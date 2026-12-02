# Creston Labs: local testing manual

Follow these steps in order. Each step says what you should see. If a step does not match, note the step number and what you saw.

## 1. Start everything

Open PowerShell in `D:\Mac\project\WorldSmith` and run:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-creston.ps1 -Worker
```

The script starts the engine, the client portal and the operations workspace, in that order. It waits for each one to answer and checks that the portal and engine share the same signing secret, without printing the secret. It ends with "Creston Labs is up". `-Worker` also starts the processing worker. Leave it out if you want to run the worker by hand.

To stop everything:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-creston.ps1 -Stop
```

Logs are in the `logs\` folder: `engine-8002.log`, `portal-3100.log`, `studio-3000.log` and `worker.log`.

## 2. Addresses

| What | Address |
|---|---|
| Client portal | http://127.0.0.1:3100 |
| Founder operations console | http://127.0.0.1:3100/ops |
| Operations workspace (studio) | http://localhost:3000/requests |
| Engine health | http://127.0.0.1:8002/health |

## 3. Client test account

Sign up at http://127.0.0.1:3100 with an email address you can read. The portal emails you a one-time code. Enter it, and the dashboard opens.

## 4. Founder sign-in

Open http://127.0.0.1:3100/ops and sign in as `crestionlabs@gmail.com`. The console lists submissions. If you see "Founder or staff role required", that account has no founder role. Run this once in the Supabase SQL editor:

```sql
update public.profiles set role = 'founder' where email = 'crestionlabs@gmail.com';
```

## 5. Create a project (as the client)

Go to Projects, then New project. Enter a name, the building type, the number of floors, and the overall width and length if you know them.

## 6. Upload drawings

Add one PDF per floor as "Floor plan". Several files can be added at once. Submit. The project shows "Plan Received", and the activity tab lists the upload.

## 7. Review in the operations workspace

1. Open http://localhost:3000/requests and press **Pull from portal**. The new submission appears once, marked "Pending review", with its drawings listed. Each drawing has an Open link that shows the original PDF.
2. Press Pull again. The note says the submission is already there, and no duplicate appears.
3. **Build** stays disabled until the founder approves the submission.

## 8. Approve (as the founder)

In `/ops`, open the project. Check the drawings and confirm the overall dimensions. Take these from the drawing, not from the client's form. For example, the test drawings state 41'-6" × 45', which is 12.65 m × 13.72 m. Then approve. You can also add notes, reject the submission or request corrections here.

Back in the workspace, press Pull again. The submission now shows as approved, and Build is enabled.

## 9. Start reconstruction

Choose one of these:

- In the workspace, press **Build** on the approved request.
- Let the worker pick it up. It polls every 10 seconds when started with `-Worker`. To process the queue once by hand, run:

```powershell
cd propertyai\floor_plan_reconstruction; .\gpu_venv\Scripts\python.exe worker.py --once --portal-url http://127.0.0.1:3100
```

## 10. Monitor the worker

In `/ops` the project moves through Claimed, Processing and Completed, with a progress percentage. Errors appear on the project with the stage that failed. The worker's own output is in `logs\worker.log`.

## 11. Inspect the 3D model

In the workspace, open the job. Check the scale step first. If the drawing has no usable dimension, the engine stops at "Needs scale confirmation" and asks for a known length. It does not guess.

At the room-type step, rooms whose label is printed in a PDF drawing are named from that label, for example "Master Bed 1" or "Toilet 2". Each one shows the drawing's stated size next to the measured size. A room is flagged when the two differ by more than 15%, or when two labels fall inside one detected room, which means a wall was missed.

Then check the model in dollhouse view, first-person view, room by room, and floor by floor.

## 12. QA (founder)

In `/ops`, compare the model with the drawings: the footprint, the walls, the rooms, the doors and windows, the number of storeys, and the stairs. Record what you checked. Do not publish a model with wrong dimensions.

## 13. Publish

In `/ops`, press **Publish**. The client's project page changes to show the 3D world.

## 14. Client access

As the client, open the project and then World. The model loads. Another client cannot see this project, because the portal answers "Project not found".

## 15. Furniture (Design Studio)

Open Project, then Design. Add an item to a room, then move it, rotate it, replace it and remove it. Reload the page: your changes are still there. An item that overlaps a wall or another item is refused with a reason.

## 16. Finishes

In Design, choose a finish for each surface. Reload the page: the choice is kept.

## 17. Quote and invoice

In `/ops`, open the project and create a quote. While the commercial rates are not approved, the quote is saved as a **draft**, marked "not payable". This is expected. Rates are approved only when the founder sets `PRICING_STATUS=approved` after agreeing real prices in `src/lib/pricing.ts`.

## 18. Checkout

As the client, the Pay button refuses payment while there is no payable quote. The message reads "There is no issued quotation…" or "This quotation is not yet payable…". Payment through Stripe works only when `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are set to **test-mode** keys. Use Stripe's test card 4242 4242 4242 4242. Never use a real card.

## 19. Clean up

Archive test submissions in the workspace with **Ignore**. Delete any test client accounts in Supabase, under Authentication, then Users.
