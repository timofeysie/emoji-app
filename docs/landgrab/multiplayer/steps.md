# LandGrab multiplayer steps

The order of work, in brief. The details are in [`multiplayer-plan.md`](multiplayer-plan.md).

**Status:** steps 1 and 2 are done. A step is finished when its *done when* check in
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
browsers and choose **Play online**. The round starts 5 seconds after the first person joins.

## 3. Referee and complete matches

- [ ] Replace the `dev` game, which starts by itself and only exists outside production
- [ ] Add the referee page and endpoints, so a signed-in user can create, name, open, start and
  end a game:
  [Referee workflow](multiplayer-plan.md#referee-workflow)
- [ ] Add the name filter: [Names and avatars](multiplayer-plan.md#names-and-avatars)
- [ ] Add joining, countdown, and results (the four extra player colours are in the game config):
  [Match lifecycle](multiplayer-plan.md#match-lifecycle)
- [ ] Add reconnect and bot takeover: [Match lifecycle](multiplayer-plan.md#match-lifecycle)

## 4. Staging and delay test

- [ ] Set up the LandGrab hostname and deploy: [Hosting](multiplayer-plan.md#hosting)
- [ ] Load test on the real Fargate task: [Measurements](multiplayer-plan.md#measurements)
- [ ] Play from Korea and Australia, add prediction, and adjust the tick rate:
  [Hiding network delay](multiplayer-plan.md#hiding-network-delay),
  [Tick rate](multiplayer-plan.md#tick-rate)

**The proof of concept is complete here.**

## 5. Safety and mobile

- [ ] **Decide first:** where to host `schedule.json` and the policy pages:
  [Decisions](multiplayer-plan.md#decisions-to-make)
- [ ] Finish the [safety and store checklist](multiplayer-plan.md#safety-and-store-requirements)
- [ ] Add online mode to the Expo app
