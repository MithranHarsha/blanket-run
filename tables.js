// The app's DynamoDB tables, defined once. store.js, test.js and the CDK stack in infra/ all read this file.
//
//   bundles   id (N)            point, type, qty, status AVAILABLE|CLAIMED|DELIVERED, claimedBy, createdAt
//   runs      id (N)            bundleId, volunteer, shelterId, status ACTIVE|DONE|CANCELLED, alert {from, alt}, createdAt
//   shelters  id (N)            name, urgent, needs {blankets: {qty, original}, jackets: {qty, original}}
//   activity  feed (S) + id (N) feed is always "all", so one Query returns the newest entries; ts, kind, msg
//   meta      pk (S)            "counter:<table>" {n}: the last id handed out
//                               "volunteer:<name>" {runId}: the volunteer's one active run (the lock that
//                               stops a second claim)
//
// Every table is on-demand (PAY_PER_REQUEST). Names are "<prefix>-<table>"; the prefix comes from TABLE_PREFIX.
const TABLES = {
  bundles:  { partitionKey: { name: 'id', type: 'N' } },
  runs:     { partitionKey: { name: 'id', type: 'N' } },
  shelters: { partitionKey: { name: 'id', type: 'N' } },
  activity: { partitionKey: { name: 'feed', type: 'S' }, sortKey: { name: 'id', type: 'N' } },
  meta:     { partitionKey: { name: 'pk', type: 'S' } },
};

const DEFAULT_PREFIX = 'blanket-run';
const prefix = () => process.env.TABLE_PREFIX || DEFAULT_PREFIX;
const tableName = (table, p = prefix()) => `${p}-${table}`;

module.exports = { TABLES, DEFAULT_PREFIX, tableName };
