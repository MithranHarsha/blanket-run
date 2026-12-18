# Blanket Run

Volunteers turn donated blankets and jackets into deliveries. Coordinators log donations and shelter requests. Everything updates live across browsers.

## Run it

```bash
npm install
npm start          # http://localhost:3000
npm test           # backend tests, including 20 simultaneous claims
```

Needs Node 18+ (tested on 22) and an internet connection in the browser (Tailwind, the Anek font and Lucide load from CDNs).

Open the app in two browser windows, enter a different name in each (Volunteer tab), and try:

1. Both press **Claim** on the same bundle: one wins, the other gets "Too late".
2. In a third window, open **Coordinator** and set a shelter's need to 0 while a volunteer is on the road. The volunteer gets an alert and a one-tap re-route.
3. Log a new donation and watch it appear on every volunteer screen.

## How it works

| Part | File | Notes |
|---|---|---|
| Backend | `server.js` | Express + SQLite (`better-sqlite3`), REST API, Server-Sent Events for live updates |
| Front end | `public/index.html` | Single page, vanilla JS, Tailwind CDN, Lucide icons |
| Tests | `test.js` | Concurrency, ownership, alerts, re-route, validation |

**The key line** (no double claiming): claiming is one conditional update,

```sql
UPDATE bundles SET status='CLAIMED', claimed_by=? WHERE id=? AND status='AVAILABLE'
```

If it changes 0 rows, someone else got there first and the API answers `409 ALREADY_CLAIMED`.

**Shelter changes**: after every change the server re-checks each active run. If a shelter no longer needs what a volunteer is carrying, the run gets an alert with the best alternative shelter. Shelters are ranked by urgency first, then by remaining need after subtracting what is already on the way.

## API

| Method | Path | Who |
|---|---|---|
| GET | `/api/state` | everyone |
| GET | `/api/events` (SSE) | everyone |
| POST | `/api/bundles/:id/claim` `{volunteer}` | volunteer |
| POST | `/api/runs/:id/deliver` / `reroute` / `release` `{volunteer}` | volunteer (own run only) |
| POST | `/api/bundles` `{point,type,qty}` | coordinator |
| PUT | `/api/shelters/:id/needs` `{type,qty}` | coordinator |
| POST | `/api/shelters` `{name,blankets,jackets,urgent}` | coordinator |
| POST | `/api/reset` | demo only |

## Moving to AWS (for the hackathon story)

| Here | On AWS |
|---|---|
| `public/index.html` | Amplify Hosting |
| Express routes | API Gateway + Lambda |
| SQLite tables | DynamoDB (`bundles`, `runs`, `shelters`) |
| Conditional `UPDATE ... WHERE status='AVAILABLE'` | `UpdateItem` with `ConditionExpression: #s = :available` |
| Server-Sent Events | AppSync subscriptions or API Gateway WebSockets |
| Alert on shelter change | DynamoDB Streams → Lambda → SNS |
| Name box | Cognito sign-in |

## Known limits of this prototype

- No real sign-in: a volunteer is just a name. Anyone typing the same name acts as that person.
- The coordinator tab is open to everyone.
- Single server process; SSE clients live in memory.
