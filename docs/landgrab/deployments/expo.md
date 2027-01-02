# LandGrab — distributing test builds with Expo

Ways to get `apps/land-grab-mobile` (Expo SDK 57) to testers without a public store
release. Store releases are covered in [`playstore.md`](playstore.md) and
[`appstore.md`](appstore.md).

Step-by-step commands for the first two routes already exist and aren't repeated here:
[`web-app-deployments.md`](../../apps/web-app-deployments.md) (building and installing) and
[`expo-account.md`](../../apps/expo-account.md) (account, plan, keystore).

External facts (limits, prices, policies) were checked on 29 December 2026.

To test multiplayer on Android phones, follow the checklist in
[LandGrab multiplayer](../../terraform/workflow.md#landgrab-multiplayer). The sync command there also
sets the game server. The plain one below makes an app for offline practice only.

## Recommendation

1. **Android testers: EAS internal distribution (APK link).** It is already configured, free,
   and needs no Google account setup. Use this now.
2. **Add EAS Update next.** The whole game is JavaScript, so nearly every change can reach
   installed test apps without a new build or reinstall.
3. **iPhone testers: a web link first, TestFlight when it matters.** Every installable iOS
   route we'd use needs the US$99/year Apple Developer Program. A hosted copy of the web game
   costs nothing and tests the same gameplay.

None of these routes replaces Google's 12-tester, 14-day closed test. That test must run
in a Play Console closed track, so testers with an EAS APK don't count towards it.

## Options compared

| Option | Android | iOS | Tester needs | Cost | Best for |
| --- | --- | --- | --- | --- | --- |
| [1. Expo Go](#1-expo-go) | Yes | Yes | Expo Go app, and our dev server running | Free | Our own quick checks |
| [2. EAS internal distribution](#2-eas-internal-distribution) | Yes, APK | Yes, registered devices only | Link or QR code | Free on Android; Apple membership for iOS | **Android testers** |
| [3. EAS Update](#3-eas-update-add-on) | Yes | Yes | A build from option 2 or 4 | Free up to 1,000 monthly active users | Fast iteration on installed builds |
| [4. TestFlight](#4-testflight-ios) | No | Yes | TestFlight app and an invite | Apple membership | **iPhone testers** |
| [5. Web link](#5-web-link-eas-hosting) | Browser | Browser | A URL | Free tier | Gameplay feedback from anyone |
| [6. Development build](#6-development-build) | Yes | Yes | A build, plus a dev server or published update | As option 2 | Developers, if we add native modules |

## Where we are today

| Item | State |
| --- | --- |
| EAS project | Linked in `app.json` (`owner`, `projectId`) |
| `preview` profile | Internal distribution, Android APK |
| `production` profile | Store build with `autoIncrement` |
| EAS Update | Not set up: no `expo-updates`, `runtimeVersion` or channels |
| iOS | Bundle ID set, but no iOS build yet and Apple membership status unknown |
| Web hosting | None set up for the LandGrab web build |

The web game is inlined into `src/generated/landGrabHtml.ts`. **Run
`npm run sync:land-grab-mobile` from the repo root before any app build or update**, or
testers get the old game.

## Before you start

The `eas` commands below need the EAS CLI and an Expo sign-in, once per machine:

```bash
npm install -g eas-cli
eas login
eas whoami     # should be timofeysie, the project owner in app.json
```

Run `eas` from `apps/land-grab-mobile`, never from the repo root.

## 1. Expo Go

Run `npm run dev:land-grab-mobile` and scan the QR code. Nothing is installed except Expo Go
itself, and the app only uses `react-native-webview`, so no custom native build is needed.

- The game stops when the dev server stops, so this isn't a way to distribute to testers.
- The device normally has to be on the same network. `expo start --tunnel` works around
  that for a live remote session.
- Expo Go must support the project's SDK. Expo announced that the App Store version moved
  to SDK 57 in September 2026. If the store version moves past 57, `eas go` builds a
  matching iOS copy through TestFlight, which needs an Apple membership.
- It doesn't show our icon, app name or real install behaviour.

## 2. EAS internal distribution

EAS builds the app in the cloud and gives us a link and QR code to share.

### Android

```bash
npm run sync:land-grab-mobile
cd apps/land-grab-mobile
eas build --platform android --profile preview
```

Testers open the link, download the APK and accept the "install unknown apps" prompt. Later
builds install over the old one, because EAS reuses the same keystore.

- **Moving to the Play version:** Play App Signing normally signs with a different key, so
  testers will probably have to uninstall the APK first. That deletes their local profile
  and game records.
- **Android developer verification:** Google now restricts apps from unverified developers.
  - Enforcement was due to start on 30 September 2026 in Brazil, Indonesia, Singapore and
    Thailand. Google says it will expand globally in 2027, and the pages we checked don't
    give dates for Australia or Korea.
  - Once it applies to sideloaded apps, testers installing an unregistered APK must turn on
    Android's "advanced flow", which includes a one-time 24-hour wait. Installing over `adb`
    is exempt.
  - The fix is to register the package name and signing key as a verified developer. The
    new Play developer account planned in `playstore.md` should cover this. Google also has
    a free limited distribution account for hobbyists, with a cap on devices (its developer
    pages say 50; a June 2026 blog post said 20).

### iOS (ad hoc)

```bash
eas device:create     # send the link to each tester to register their device
eas build --platform ios --profile preview
```

- Needs a paid Apple Developer Program membership.
- Each device must be registered **before** the build. Adding a tester later means a new
  build, or re-signing with `eas build:resign`.
- Limited to 100 iPhones per year, and removed devices still count.
- Testers must turn on Developer Mode on iOS 16 or later.

For more than a couple of iPhones, TestFlight is less work with the same membership.

### Who can open the link

Anyone with the URL can install the build by default. To require an Expo sign-in, turn off
**Unauthenticated access to internal builds** in the EAS project settings. That is more
secure but means testers need Expo accounts with access to the project.

## 3. EAS Update (add-on)

EAS Update sends new JavaScript to apps that are already installed. It isn't a way to
install the app: testers first need a build from option 2 or 4 that includes `expo-updates`.

It suits LandGrab because the game itself is a string inside the JavaScript bundle.

| Can be sent as an update | Needs a new build |
| --- | --- |
| Game rules, bots, graphics, UI | Expo SDK or React Native upgrade |
| `App.tsx` changes | Adding or upgrading a native module |
| Game server URL | App icon, name, permissions, orientation |

### One-time setup

```bash
cd apps/land-grab-mobile
npx expo install expo-updates
eas update:configure
```

Then:

1. Add `"channel": "preview"` to the `preview` profile in `eas.json`, and
   `"channel": "production"` to `production`.
2. Set `"runtimeVersion": { "policy": "appVersion" }` in `app.json`. Updates then only reach
   builds with the same `expo.version`, so bump the version whenever native code changes.
3. Make a new preview build and have testers install it. Existing APKs can't receive updates.

### Sending an update

```bash
npm run sync:land-grab-mobile
cd apps/land-grab-mobile
eas update --channel preview --environment preview --message "Bot tuning"
```

- Updates download in the background, so a tester may need to close and reopen the app
  twice to see one.
- `EXPO_PUBLIC_LAND_GRAB_SERVER_URL` is baked in when the update is published. The `env`
  block in `eas.json` applies to builds only, so set the variable in the EAS `preview`
  environment and have both use it.
- Setting this up for testing doesn't commit us to using it in production. That is still
  open question 4 in `playstore.md`. If the answer is no, leave the channel out of the
  `production` profile and disable updates there.

## 4. TestFlight (iOS)

TestFlight is Apple's service, but Expo handles the build, signing and upload:

```bash
npm run sync:land-grab-mobile
cd apps/land-grab-mobile
npx testflight
```

This is the same as building with the `production` profile and running `eas submit`.

| | Internal testers | External testers |
| --- | --- | --- |
| Limit | 100 | 10,000 |
| Who | People added to our App Store Connect team | Anyone, by email or public link |
| Apple review | None | Beta App Review for the first build of each version |

- Needs a paid Apple Developer Program membership and an App Store Connect app record. No
  device registration.
- Builds expire 90 days after upload.
- The work counts towards the App Store release. Confirm the bundle ID first, because
  `com.emojiapp.landgrab` is hard to change afterwards, and give the app an icon without
  transparency. See [`appstore.md`](appstore.md) Phases 0–3.

## 5. Web link (EAS Hosting)

The mobile app is a wrapper around the web game, so testers can play the same game in a
browser, including on iPhones, with nothing to install.

```bash
npm run build:land-grab-web
cd apps/land-grab-mobile
eas deploy --export-dir ../land-grab-web/dist
```

This gives a preview URL on `expo.app`. Add `--prod` for a stable address.

- **Untested for this project.** EAS Hosting is documented for Expo web exports, and ours is
  a Vite build. The CLI's `--export-dir` option should accept it, but try it before promising
  a link. `--dry-run` packages the files without uploading them. The command is also still
  marked as a preview feature.
- The build is a single static `index.html`, so GitHub Pages or any static host is an easy
  fallback.
- The free plan includes 100,000 requests a month. Preview deployments are deleted after
  30 days.
- The URL is public. It also doesn't test the app shell: WebView behaviour, landscape lock,
  the Android back button, or offline launch.

## 6. Development build

A development build is our own version of Expo Go, with our native modules included. It
needs `expo-dev-client` and a `development` profile with `"developmentClient": true`.

We don't need one while `react-native-webview` is the only native module. It becomes useful
if we add a module Expo Go doesn't include. It's a developer tool, so give testers a
`preview` build instead.

## Costs and limits

| Item | Cost | Notes |
| --- | --- | --- |
| Expo Free plan | $0 | Up to 15 Android and 15 iOS builds a month, in a low-priority queue. New builds stop at the limit until the 1st of the next month; there are no overage charges |
| EAS Update on Free | $0 | 1,000 monthly active users, 100 GiB bandwidth |
| Expo Starter plan | $19/month plus usage | $45 build credit and 3,000 update users. Only worth it if we hit the build limit |
| Apple Developer Program | US$99/year | Needed for ad hoc and TestFlight |
| Local builds | $0 | `eas build --local` or `npx expo run:android --variant release` don't use the cloud quota, but need the Android or Xcode tools installed |

EAS Update helps with the build limit too, because game changes no longer use up a build.

## Suggested next steps

- [ ] Sync the web bundle, make a fresh Android `preview` build and send the link to two or
  three testers.
- [ ] Try the web link with `eas deploy --dry-run`, then a real preview deployment.
- [ ] Set up EAS Update on the `preview` profile and rebuild, ideally before inviting more
  testers so nobody has to reinstall.
- [ ] Decide whether to pay for the Apple Developer Program now or wait until the App Store
  work starts.
- [ ] When the Play developer account exists, check that `com.emojiapp.landgrab` and the EAS
  signing key are registered for developer verification.
- [ ] Move Android testers to a Play closed track when the 14-day test starts.

## Sources

- Expo: [internal distribution](https://docs.expo.dev/build/internal-distribution/),
  [EAS Update introduction](https://docs.expo.dev/eas-update/introduction/) and
  [setup](https://docs.expo.dev/eas-update/getting-started/),
  [TestFlight](https://docs.expo.dev/submit/testflight/),
  [EAS Hosting](https://docs.expo.dev/eas/hosting/introduction/),
  [development builds](https://docs.expo.dev/develop/development-builds/introduction/),
  [pricing](https://expo.dev/pricing), [billing FAQ](https://docs.expo.dev/billing/faq/),
  [Expo Go SDK 57 announcement](https://x.com/expo/status/2095214214118089148)
- Google: [developer verification](https://developer.android.com/developer-verification),
  [FAQ](https://developer.android.com/developer-verification/guides/faq),
  [limited distribution accounts](https://developer.android.com/developer-verification/guides/limited-distribution)
