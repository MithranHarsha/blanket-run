# Blanket Run: 3-minute demo video

Judges see only this video, so it has to show who the app is for, the two hard parts working live, and where AWS fits. The script below runs 3:00 with the demo data that **Reset demo data** loads. Every step uses the real buttons, so nothing has to be faked.

## Before you record

- [ ] Signed in to AWS, the five `blanket-run-*` tables deployed, and `npm start` running.
- [ ] Coordinator → **Demo tools** → **Reset demo data**, so the numbers below match.
- [ ] The weather is not simulated (the Weather panel shows no "Stop simulating" button).
- [ ] Three windows, each in its own browser profile. The volunteer's name is saved per browser profile, so two tabs in one profile share a name:
  - **Asha** (volunteer): normal Chrome window, made narrow like a phone (about 420 px wide).
  - **Ravi** (volunteer): Chrome Incognito window, also narrow.
  - **Coordinator**: Safari, or a second Chrome profile.
- [ ] Record the opening shot (0:00) in Ravi's window first, before any name is typed. Then type the names: Asha's window gets "Asha", Ravi's gets "Ravi". After that, don't reload the volunteer windows.
- [ ] Click around once so the first slow requests happen before you record.
- [ ] Browser zoom 110–125%, bookmarks bar hidden, Do Not Disturb on.
- [ ] Record with Cmd-Shift-5 (macOS) at 1920×1080. Record the voice-over separately if you can; it's easier to fix.

Layout: Asha and Ravi side by side on the left, the coordinator on the right.

## Script

Read the narration aloud with a timer. If it runs long, cut words, not scenes.

### 0:00–0:15 · Who it's for

**Screen**: Ravi's window before he types his name: the **Ready for a run?** card with the three steps.

**Say**: "Every winter, volunteer groups in Delhi collect blankets and jackets for the city's night shelters. Getting them from a temple gate or a corner shop to the shelter that needs them is phone calls and guesswork. Blanket Run turns that pile of donations into deliveries."

### 0:15–0:40 · The coordinator's picture

**Screen**: Coordinator window. Point at **Shelters** (Night Shelter needs 20 blankets, Rain Basera 12 jackets). Click **Log donation** → tap the **School Gate** chip → **Jackets** → 10 → **Add bundle**. Cut to Asha's window: the new bundle flashes into **Pickups waiting**.

**Say**: "A coordinator logs donations as they arrive and keeps each shelter's needs current. The moment a bundle is added, every volunteer sees it, with no refresh."

### 0:40–1:05 · One volunteer's run

**Screen**: Asha taps **Claim** on **8 blankets** at **Shiv Mandir**. Her ticket appears: Shiv Mandir → Night Shelter. She drags **Slide to mark delivered** to the end. The "Delivered 8 blankets to Night Shelter" message appears, the progress bar moves, and Night Shelter's meter fills a little.

**Say**: "Asha claims a bundle. The app sends her to the shelter with the most unmet need and gives her a ticket: where to pick up and where to drop off. One slide marks it delivered, and every screen updates."

### 1:05–1:35 · Hard part 1: two volunteers, one bundle

**Screen**: Asha and Ravi both hover over **Claim** on **12 blankets** at **Corner Kirana**. Count "three, two, one" and both tap. One gets a ticket. The other sees the red message "Too late. … claimed it first." (Whoever wins, they're the volunteer in the next scene.)

Then Coordinator → **Demo tools** → **Race test** → bundle **15 blankets at School Gate**, **50** volunteers → **Start race**. The dots fill in: one gold, 49 grey, then "**No double claims.**"

**Say**: "Now the hard part. Two volunteers go for the same bundle at the same moment. Exactly one gets it; the other is told straight away. To show it isn't luck, here are fifty claims on one bundle at once: one winner, forty-nine told 'too late', and no double claims. The guarantee is a single conditional write in DynamoDB."

### 1:35–2:05 · Hard part 2: a shelter's needs change mid-route

**Screen**: The winner's ticket shows Corner Kirana → Night Shelter. In the coordinator window, set Night Shelter **Blankets** to **0** (type 0 in the box and press Tab). The volunteer's ticket changes at once: Night Shelter is struck through, with "**Rain Basera** still needs blankets. Take them there instead?" Tap **Go to Rain Basera**, then **Slide to mark delivered**.

**Say**: "The other hard part: a shelter's needs change while someone is on the way. Night Shelter just got blankets from elsewhere, so the coordinator sets it to zero. The volunteer is told immediately, sees who still needs them, and re-routes with one tap. Nothing turns up where it isn't needed."

### 2:05–2:25 · Winter

**Screen**: Coordinator → **Demo tools** → **Simulate a 3°C night**. Close the drawer: shelters that still need something get **Cold night** tags. Cut to a volunteer window: the banner "Cold night in Delhi: 3°C expected (simulated for a demo)" lists what each shelter is still short.

**Say**: "Every half hour the app reads Delhi's forecast. On a cold night, every shelter still short is flagged and volunteers see exactly what's missing. This one is simulated for the demo, and the app always says so."

### 2:25–2:50 · Where AWS fits

**Screen**: The AWS console → DynamoDB → Tables: the five `blanket-run-*` tables. Open `blanket-run-bundles` → Explore items: show a bundle's `status` and `claimedBy`. Then `store.js`, the claim transaction (`ConditionExpression: '#s = :available'`). If the CDK stack is deployed, finish on the CloudFormation stack or the "Running on AWS" diagram in the README.

**Say**: "Everything is stored in Amazon DynamoDB, in five on-demand tables. Every claim is one DynamoDB transaction, and its bundle update only goes through while the bundle is still waiting. That's why two people can never get the same one." Say this next line only if the CDK stack is deployed: "The same code runs on AWS Lambda behind API Gateway, deployed with the AWS CDK."

### 2:50–3:00 · Close

**Screen**: A volunteer window: the progress bar and the delivered count.

**Say**: "Blanket Run: fewer phone calls, no double trips, and blankets where they're needed tonight."

## What each scene earns

| Judging criterion | Where the video shows it |
|---|---|
| Idea and impact | 0:00 who it's for, 2:05 the cold night, 2:50 the close |
| Built on AWS | 2:25 DynamoDB tables and the conditional transaction (plus Lambda and CDK, if deployed) |
| Design and usability | 0:00 the three-step start card, 0:40 claim and slide: two taps for a whole run |
| The execution | 1:05 and 1:35: both hard parts working live, not described |
| The demo video | Under 3:00, with who, what and where AWS fits |

## Don'ts

- Don't present **Demo tools** as a feature for volunteers. Call the race test what it is: a stress test.
- Don't mention AWS services that aren't running (Amplify, EventBridge, Cognito, SNS). Judges check.
- Don't leave dead air on loading. If a request is slow, cut it in editing.
- Move the cursor slowly and pause a moment on every result before moving on.
