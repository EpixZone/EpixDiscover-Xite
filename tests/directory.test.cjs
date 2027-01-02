"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Directory, sourceKey, fileKey, project, search, actor, kind } = require("../directory.js");
const source = require("../source.js");
const root = require("../content.json");
const address = "epix18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adzssg3m5n";
const index = "epix1qgpqyqszqgpqyqszqgpqyqszqgpqyqszkufwp3";
const signer = "epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs";
const id = "a".repeat(32);
const href = source.link(address, id);
const key = fileKey(address, id);
const decision = { remove: 12, total: 16, removed: true, own: null };
const below = { remove: 11, total: 15, removed: false, own: null };
const file = { name: "Spring.pdf", size: 321, type: "application/pdf", revision: "d".repeat(64) };
const metadata = { version: 1, ...file, title: "Seasons", description: "Field notes" };

function listing(itemId = id, parent = address, xid = "alice.epix", clock = 1) {
  return { address: parent, itemId, key: fileKey(parent, itemId), slot: "listing", clock, xid, value: { ...metadata } };
}

function fixture() {
  const site = { address: index, content: { ...root, address: index }, auth_address: signer,
    cert_user_id: "alice@xid.epix", xid_directory: "alice.epix" };
  const result = { version: 1, itemListings: true, itemVotes: true, minimum: 10, percent: 75,
    entries: [listing()], counts: { [key]: { ...below } } };
  const writes = [];
  const behavior = { value: { ...file, address, itemId: id }, change() {}, status: "ok", reads: 0 };
  const directory = new Directory(async (command, params) => {
    if (command === "siteInfo") return structuredClone(site);
    if (command === "communityIndexList") return structuredClone(result);
    writes.push([command, params]);
    return behavior.status;
  }, {
    ...source,
    async inspect(call, target) {
      assert.equal(target, href);
      behavior.reads++;
      behavior.change();
      return structuredClone(behavior.value);
    }
  });
  const user = actor(site);
  return { site, result, writes, behavior, directory, user, row: project(result, user).rows[0] };
}

test("signed policy and client support are required, including at the write boundary", async () => {
  const f = fixture();
  for (const patch of [{ itemVotes: false }, { itemListings: undefined }, { minimum: 9 }, { percent: 51 },
    { version: 2 }, { counts: { [key]: { ...decision, removed: false } } },
    { counts: { [key]: { ...below, own: "other" } } },
    { entries: [{ ...listing(), key: sourceKey(address) }] }]) {
    assert.throws(() => project({ ...f.result, ...patch }, f.user));
  }
  const other = structuredClone(f.site);
  delete other.content.settings.communityIndex.itemListings;
  assert.throws(() => actor(other));
  f.result.itemListings = false;
  await assert.rejects(f.directory.vote(f.user, f.row, "source", "keep"));
  assert.deepEqual(f.writes, []);
});

test("search, paging and filters use live item keys and never fetch sources", async () => {
  const f = fixture();
  f.result.entries = Array.from({ length: 28 }, (_, n) => {
    const row = listing(n.toString(16).padStart(32, "0"), address, n % 2 ? "alice.epix" : "bob.epix", n + 1);
    row.value.title = "Title " + n;
    if (n === 24) row.value.type = "video/mp4";
    return row;
  });
  f.result.counts[f.result.entries[27].key] = decision;
  const view = await f.directory.read();
  assert.equal(search(view).total, 27);
  assert.equal(search(view).rows[0].title, "Title 26");
  assert.equal(search(view, { page: 99 }).rows.length, 3);
  assert.equal(search(view, { text: "Title 27" }).total, 0);
  assert.equal(search(view, { text: "spring.pdf FIELD bob.epix", kind: "video" }).total, 1);
  assert.equal(search(view, { text: address, publisher: "bob.epix" }).total, 14);
  assert.equal(search(view, { mine: true }).total, 13);
  assert.equal(f.behavior.reads, 0);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(["application/zip", "image/png", "audio/ogg", "text/plain"].map(kind), ["archive","image","audio","file"]);
});

test("independent submissions share a file decision, while siblings survive until source removal", () => {
  const { result, user } = fixture();
  result.entries.push(listing(id, address, "bob.epix", 2), listing("b".repeat(32)), listing(id, signer));
  let view = project(result, user);
  assert.equal(search(view).total, 3);
  assert.equal(search(view).rows[0].xid, "bob.epix");
  assert.equal(search(view, { mine: true }).total, 3);
  result.counts[key] = decision;
  view = project(result, user);
  assert.equal(search(view).total, 2);
  assert.equal(search(view, { source: address }).total, 1);
  result.counts[sourceKey(address)] = decision;
  assert.deepEqual(project(result, user).rows.map(row => row.address), [signer]);
});

test("ignore unrelated records, malformed metadata and confidential fields", () => {
  const { result, user } = fixture();
  for (const change of [
    { title: "" }, { description: href }, { description: "&share=private" }, { name: "../x" },
    { name: "doc\u202efile" }, { size: -1 }, { size: 1.1 }, { title: "x".repeat(121) },
    { groups: [] }, { envelope: {} }, { thumbnail: "data" }, { revision: "abcd" }, { xid: "other.epix" }
  ]) {
    result.entries = [{ ...listing(), value: { ...metadata, ...change } }];
    assert.equal(project(result, user).rows.length, 0);
  }
  result.entries = [{ ...listing(), slot: "other" }, { ...listing(), itemId: undefined }];
  assert.equal(project(result, user).rows.length, 0);
});

test("only a reviewed public file can be listed, and the write sends no private metadata", async () => {
  const { directory, user, behavior, writes } = fixture();
  await assert.rejects(directory.prepare(user, href + "&share=v1.secret"));
  assert.equal(behavior.reads, 0);
  behavior.value.groups = ["Never publish"];
  const draft = await directory.prepare(user, href);
  assert.equal(draft.title, metadata.title);
  assert.ok(Object.isFrozen(draft));
  assert.throws(() => directory.metadata(draft, "Title", href));
  await assert.rejects(directory.publish({ ...draft }, "A", "B"));
  assert.deepEqual(writes, []);
  await directory.publish(draft, "  Seasons ", "Field notes");
  assert.equal(behavior.reads, 2);
  await assert.rejects(directory.publish(draft, "Seasons", "Field notes"));
  assert.deepEqual(writes, [["communityIndexPut", { address, itemId: id, slot: "listing", value: metadata }]]);
});

test("a changed revision, xID, directory or withdrawal invalidates a pending review", async () => {
  for (const change of [
    f => { f.behavior.value.revision = "f".repeat(64); },
    f => { f.behavior.value.size++; },
    f => { f.site.auth_address = index; },
    f => { f.site.address = f.site.content.address = signer; },
    f => { f.result.entries = []; },
    f => { f.result.entries[0].clock++; },
    f => { f.result.counts[key] = decision; },
    f => { f.behavior.change = () => { f.result.counts[sourceKey(address)] = decision; }; }
  ]) {
    const f = fixture();
    const draft = await f.directory.prepare(f.user, href);
    change(f);
    await assert.rejects(f.directory.publish(draft, "Seasons", "Field notes"));
    await assert.rejects(f.directory.verify(f.user, f.row));
    assert.deepEqual(f.writes, []);
  }
});

test("votes never require a source grant and use distinct native targets", async () => {
  for (const reason of ["abuse", "scam", "malware", "keep"]) {
    const { result, directory, user, row, behavior, writes } = fixture();
    await directory.vote(user, row, "file", reason);
    result.counts[key].own = reason;
    await assert.rejects(directory.vote(user, row, "file", reason));
    await directory.vote(user, row, "source", reason);
    result.counts[sourceKey(address)] = { ...below, own: reason };
    await assert.rejects(directory.vote(user, row, "source", reason));
    assert.equal(behavior.reads, 0);
    assert.deepEqual(writes, [["communityIndexVote", {address, reason, itemId:id}], ["communityIndexVote", {address, reason}]]);
  }
});

test("withdrawal is publisher scoped and still works with an unavailable source", async () => {
  const { directory, user, row, behavior, writes } = fixture();
  await assert.rejects(directory.withdraw(user, { ...row, xid: "bob.epix" }));
  await directory.withdraw(user, row);
  assert.equal(behavior.reads, 0);
  assert.deepEqual(writes, [["communityIndexPut", { address, itemId:id, slot:"listing", value:null }]]);
  behavior.status = null;
  await assert.rejects(directory.vote(user, row, "file", "abuse"), /confirm/);
});

test("anonymous readers can check listings, but cannot publish, withdraw or vote", async () => {
  const { site, directory, row, writes } = fixture();
  delete site.cert_user_id;
  const { user } = await directory.read();
  assert.equal(user.name, null);
  assert.equal((await directory.verify(user, row)).href, href);
  await assert.rejects(directory.prepare(user, href));
  await assert.rejects(directory.withdraw(user, row));
  await assert.rejects(directory.vote(user, row, "file", "keep"));
  assert.deepEqual(writes, []);
});

test("cancelling a lookup stops the final action after the source responds", async () => {
  const { directory, user, behavior, writes } = fixture();
  const draft = await directory.prepare(user, href);
  const controller = new AbortController();
  behavior.change = () => controller.abort();
  await assert.rejects(directory.publish(draft, "A", "B", controller.signal), /abort/i);
  assert.deepEqual(writes, []);
});

test("voting defaults on but control requires explicit owner capability", async () => {
  const { directory, result, writes, user } = fixture();
  const view = await directory.read();
  assert.equal(view.moderation, true);
  assert.equal(view.canSetModeration, false);
  await assert.rejects(directory.setModeration(view, false), /owner/);
  for (const patch of [{ moderation: 0 }, { moderation: null }, { canSetModeration: "true" }]) {
    assert.throws(() => project({ ...result, ...patch }, user));
  }
  assert.deepEqual(writes, []);
});

test("the directory owner can sign either voting change without an xID and publish the signed root", async () => {
  for (const enabled of [true, false]) {
    const { site, result, directory, writes } = fixture();
    delete site.cert_user_id;
    Object.assign(result, { canSetModeration: true, moderation: !enabled });
    const view = await directory.read();
    assert.equal(view.user.name, null);
    await directory.setModeration(view, enabled);
    assert.deepEqual(writes, [
      ["communityIndexSetModeration", { enabled, expected: !enabled }],
      ["sitePublish", { inner_path: "content.json", sign: false }]
    ]);
  }
});

test("a stale owner prompt cannot change the policy, and a rejected signature never publishes", async () => {
  for (const change of [
    f => { f.site.address = f.site.content.address = signer; },
    f => { f.result.canSetModeration = false; },
    f => { f.result.moderation = false; }
  ]) {
    const f = fixture();
    f.result.canSetModeration = true;
    const view = await f.directory.read();
    change(f);
    await assert.rejects(f.directory.setModeration(view, false), /changed/);
    assert.deepEqual(f.writes, []);
  }
  const { result, directory, behavior, writes } = fixture();
  result.canSetModeration = true;
  behavior.status = { error: "stale" };
  await assert.rejects(directory.setModeration(await directory.read(), false), /could not confirm/);
  assert.deepEqual(writes, [["communityIndexSetModeration", { enabled: false, expected: true }]]);
});

test("after a signature, failed publication is reported separately", async () => {
  const { directory, result } = fixture();
  result.canSetModeration = true;
  const call = directory.call;
  for (const publish of [() => null, () => Promise.reject(new Error("offline"))]) {
    directory.call = (cmd, params) => cmd === "sitePublish" ? publish() : call(cmd, params);
    await assert.rejects(directory.setModeration(await directory.read(), false), /saved locally/);
  }
});

test("disabling voting blocks stale ballots while keeping removals, verification, submissions and withdrawals", async () => {
  const { directory, result, writes, user, row } = fixture();
  result.moderation = false;
  for (const scope of ["source", "file"]) {
    await assert.rejects(directory.vote(user, row, scope, "keep"), /voting is off/);
  }
  assert.equal((await directory.verify(user, row)).href, href);
  const draft = await directory.prepare(user, href);
  await directory.publish(draft, "Seasons", "Field notes");
  await directory.withdraw(user, row);
  assert.deepEqual(writes.map(([cmd]) => cmd), ["communityIndexPut", "communityIndexPut"]);
  result.counts[key] = decision;
  assert.equal((await directory.read()).rows.length, 0);
  await assert.rejects(directory.prepare(user, href), /removed/);
});

test("the checked creator remains distinct from the listing publisher and never enters a listing", async () => {
  const { behavior, directory, user, row, writes } = fixture();
  const creator = { xid: "artist.epix", author: index };
  behavior.value.creator = creator;
  assert.equal(row.xid, "alice.epix");
  assert.deepEqual(await directory.verify(user, row), { href, creator });
  const draft = await directory.prepare(user, href);
  assert.deepEqual(draft.creator, creator);
  await directory.publish(draft, metadata.title, metadata.description);
  assert.deepEqual(writes[0][1].value, metadata);
  behavior.value.creator = null;
  assert.deepEqual(await directory.verify(user, row), { href, creator: null });
});

test("creator changes or a revoked link require another review before listing", async () => {
  const xid = { v: 2, kind: "xid", xid: "artist.epix", author: index, signature: "first" };
  const wallet = { v: 2, kind: "wallet", account: "0x" + "ab".repeat(20), signature: "second" };
  for (const [creator, change] of [
    [xid, null], [xid, { ...xid, xid: "other.epix" }], [xid, { ...xid, author: signer }],
    [xid, { v: 1, xid: xid.xid, author: index, signature: xid.signature }],
    [xid, wallet], [wallet, null], [null, wallet], [wallet, { ...wallet, account: "0x" + "cd".repeat(20) }],
    [wallet, { ...wallet, signature: "replacement" }]
  ]) {
    const { behavior, directory, user, writes } = fixture();
    behavior.value.creator = creator;
    const draft = await directory.prepare(user, href);
    behavior.value.creator = change;
    await assert.rejects(directory.publish(draft, "Title", ""), /Creator verification changed/);
    assert.deepEqual(writes, []);
  }
});
