import assert from "node:assert/strict";
import { test } from "node:test";
import type { SearchObject } from "imapflow";
import { moveVerified, summarizeMove, type MoveClient } from "../src/mail.js";

/**
 * A pretend folder that always answers OK, like the Gmail reply that once hid
 * a move of 99 messages that never happened. `moves[i]` decides what the i-th
 * MOVE command really takes out of the folder; by default it takes everything.
 */
function fakeFolder(uids: number[], moves: ((asked: number[]) => number[])[] = []) {
  const folder = new Set(uids);
  const log = { moves: [] as number[][], noops: 0 };
  const client: MoveClient = {
    async search(query: SearchObject) {
      const asked = String(query.uid).split(",").map(Number);
      return asked.filter((uid) => folder.has(uid));
    },
    async messageMove(range: number[]) {
      log.moves.push(range);
      const act = moves[log.moves.length - 1] ?? ((asked: number[]) => asked);
      for (const uid of act(range)) folder.delete(uid);
      return { path: "INBOX", destination: "Trash" };
    },
    async noop() {
      log.noops += 1;
    },
  };
  return { client, folder, log };
}

const nothing = () => [];

test("move: counts the messages that really left the folder", async () => {
  const { client, folder, log } = fakeFolder([1, 2, 3]);
  const out = await moveVerified(client, [1, 2, 3], "Trash");
  assert.deepEqual(out, { requested: 3, moved: [1, 2, 3], notFound: [], notMoved: [], retried: 0, refused: false });
  assert.equal(folder.size, 0);
  assert.equal(log.moves.length, 1);
  assert.equal(log.noops, 0);
  assert.deepEqual(summarizeMove(out, "INBOX", "Trash"), { moved: 3 });
});

test("move: an OK that moved nothing gets one more try", async () => {
  const { client, folder, log } = fakeFolder([1, 2, 3], [nothing]);
  const out = await moveVerified(client, [1, 2, 3], "Trash");
  assert.deepEqual(out.moved, [1, 2, 3]);
  assert.equal(out.retried, 3);
  assert.equal(log.moves.length, 2);
  assert.equal(log.noops, 1);
  assert.equal(folder.size, 0);
  assert.deepEqual(summarizeMove(out, "INBOX", "Trash"), { moved: 3, retried: 3 });
});

test("move: a server that never moves anything is an error, not a count", async () => {
  const { client, folder } = fakeFolder([1, 2, 3], [nothing, nothing]);
  const out = await moveVerified(client, [3, 2, 1], "Trash");
  assert.deepEqual(out.moved, []);
  assert.deepEqual(out.notMoved, [3, 2, 1]);
  assert.equal(out.refused, false);
  assert.equal(folder.size, 3);
  assert.throws(
    () => summarizeMove(out, "INBOX", "Trash"),
    /nothing moved: the server answered OK twice, but all 3 messages are still in INBOX/,
  );
});

test("move: a refused move says so", async () => {
  const { client, folder } = fakeFolder([1, 2]);
  const refusing: MoveClient = { ...client, messageMove: async () => false };
  const out = await moveVerified(refusing, [1, 2], "Nope");
  assert.equal(out.refused, true);
  assert.equal(folder.size, 2);
  assert.throws(() => summarizeMove(out, "INBOX", "Nope"), /refused to move 2 messages to "Nope"/);
});

test("move: a partial move lists what stayed behind", async () => {
  const evens = (asked: number[]) => asked.filter((uid) => uid % 2 === 0);
  const { client, log } = fakeFolder([1, 2, 3, 4], [evens, evens]);
  const out = await moveVerified(client, [1, 2, 3, 4], "Trash");
  assert.deepEqual(out.moved, [2, 4]);
  assert.deepEqual(out.notMoved, [1, 3]);
  assert.deepEqual(log.moves, [[1, 2, 3, 4], [1, 3]]);
  const summary = summarizeMove(out, "INBOX", "Trash");
  assert.equal(summary.moved, 2);
  assert.deepEqual(summary.notMoved, [1, 3]);
  assert.match(summary.warning ?? "", /^2 of 4 messages moved\. Still in INBOX: 2 messages \(notMoved\)/);
});

test("move: UIDs not in the folder are reported apart and never sent", async () => {
  const { client, log } = fakeFolder([1, 2]);
  const out = await moveVerified(client, [1, 2, 99, 2], "Trash");
  assert.equal(out.requested, 3);
  assert.deepEqual(out.moved, [1, 2]);
  assert.deepEqual(out.notFound, [99]);
  assert.deepEqual(log.moves, [[1, 2]]);
  const summary = summarizeMove(out, "INBOX", "Trash");
  assert.equal(summary.moved, 2);
  assert.match(summary.warning ?? "", /Not in INBOX to begin with: 1 message \(notFound\)/);
});

test("move: nothing to move is not an error", async () => {
  const { client, log } = fakeFolder([]);
  const out = await moveVerified(client, [7, 8], "Trash");
  assert.deepEqual(log.moves, []);
  const summary = summarizeMove(out, "INBOX", "Trash");
  assert.equal(summary.moved, 0);
  assert.deepEqual(summary.notFound, [7, 8]);
});

test("move: big requests go out in chunks of 500", async () => {
  const uids = Array.from({ length: 1200 }, (_, i) => i + 1);
  const { client, log } = fakeFolder(uids);
  const out = await moveVerified(client, uids, "Trash");
  assert.equal(out.moved.length, 1200);
  assert.deepEqual(log.moves.map((m) => m.length), [500, 500, 200]);
});

test("move: a check the server refuses is an error, never 'all moved'", async () => {
  // Before the move: nothing is sent at all.
  const first = fakeFolder([1, 2]);
  const refuseFirst: MoveClient = { ...first.client, search: async () => false };
  await assert.rejects(moveVerified(refuseFirst, [1, 2], "Trash"), /did not answer/);
  assert.deepEqual(first.log.moves, []);

  // After the move: the result cannot be confirmed, so it says so.
  const second = fakeFolder([1, 2]);
  let searches = 0;
  const refuseSecond: MoveClient = {
    ...second.client,
    search: async (query, options) => (++searches === 2 ? false : second.client.search(query, options)),
  };
  await assert.rejects(moveVerified(refuseSecond, [1, 2], "Trash"), /was sent, but checking the result failed/);
});
