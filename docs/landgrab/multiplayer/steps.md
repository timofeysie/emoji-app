# LandGrab multiplayer steps

The order of work, in brief. The details are in [`multiplayer-plan.md`](multiplayer-plan.md).

**Status:** steps 1 to 3 are done. Step 4's code is built; deploying and measuring are left. A step is finished when its *done when* check in
[Build steps](multiplayer-plan.md#build-steps-proposed) passes.

## 1. Server foundations

- [x] Route WebSocket upgrades by path, and build `land-grab-core` for the server:
  [Server work](multiplayer-plan.md#server-work-the-code-needs-first)
- [x] Put the tick rate and other shared settings in one file:
  [Game config](multiplayer-plan.md#game-config)
- [x] Add the shared protocol package: [Protocol](multiplayer-plan.md#protocol-draft-proposed),
  [Input checks](multiplayer-plan.md#input-checks)
- [x] Run one 40×60 game with a tick loop:
  [Architecture](multiplayer-plan.md#proposed-architecture)

## 2. Two browsers, one match

- [x] Separate drawing from simulation in `LandGrabDemo.tsx`:
  [Architecture](multiplayer-plan.md#proposed-architecture)
- [x] Add an online mode that draws server state, and keep offline practice working

To try it, run `npm run dev` and `npm run dev:land-grab-web`, open the LandGrab page in two
browsers and choose **Play online**. Since step 3, a referee has to open a game first: see below.

## 3. Referee and complete matches

- [x] Replace the `dev` game, which starts by itself and only exists outside production
- [x] Add the referee page and endpoints, so a signed-in user can create, name, open, start and
  end a game:
  [Referee workflow](multiplayer-plan.md#referee-workflow)
- [x] Add the name filter: [Names and avatars](multiplayer-plan.md#names-and-avatars)
- [x] Add joining, countdown, and results (the four extra player colours are in the game config):
  [Match lifecycle](multiplayer-plan.md#match-lifecycle)
- [x] Add reconnect and bot takeover: [Match lifecycle](multiplayer-plan.md#match-lifecycle)

To try it, run `npm run dev` and `npm run dev:land-grab-web`. As the referee, open **LandGrab** in
the emoji-app menu, create a game and choose **Open for Joining**. Players open the LandGrab page,
choose **Play online** and pick the game.

## 4. Staging and delay test

- [x] Set up the LandGrab hostname in Terraform, and serve the player page there:
  [Hosting](multiplayer-plan.md#hosting)
- [x] Add prediction: [Hiding network delay](multiplayer-plan.md#hiding-network-delay)
- [x] Write the load test and a local delay simulator
- [ ] Deploy
- [ ] Load test on the real Fargate task, then set a limit on games at once:
  [Measurements](multiplayer-plan.md#measurements)
- [ ] Play from Korea and Australia, and adjust the tick rate:
  [Tick rate](multiplayer-plan.md#tick-rate)

**Deploy, and test on Android phones,** with the checklist in
[LandGrab multiplayer](../../terraform/workflow.md#landgrab-multiplayer) in the staging workflow.

**Load test.** Take the referee's access token from a signed-in emoji-app tab: any `/api` request's
`Authorization` header, without `Bearer`. Raise `--games` until the tick gaps or `/api/badges` get
worse. The server also logs one `round_ended` line per round, with tick times and late inputs.

```sh
LAND_GRAB_TOKEN=... npm run load:land-grab -- --url https://landgrab.kogs.link --games 1,2,4,8
aws logs tail /ecs/emoji-staging-task --since 10m --region ap-southeast-2 | grep round_ended
```

**Delay test.** Testers open `https://landgrab.kogs.link/?stats`. It shows their delay and how often
the server corrected their boat, and **Hide delay** turns prediction off to compare. Write down each
tester's delay, corrections and opinion. Then change `TICK_MS` in the game config if needed.

To feel a slow connection locally, with `npm run dev` running:

```sh
npm run delay:land-grab -- --rtt 150
VITE_LAND_GRAB_SERVER_URL=http://localhost:3001 npm run dev:land-grab-web    # then open it with ?stats
```

**The proof of concept is complete here.**

## 5. Safety and mobile

- [ ] **Decide first:** where to host `schedule.json` and the policy pages:
  [Decisions](multiplayer-plan.md#decisions-to-make)
- [ ] Finish the [safety and store checklist](multiplayer-plan.md#safety-and-store-requirements)
- [ ] Add online mode to the Expo app
