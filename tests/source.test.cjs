"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const source = require("../source.js");

const legacy = "epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs";
const hybrid = "epix18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adzssg3m5n";
const itemId = "1c".repeat(16);
const href = "epix://" + hybrid + "/?file=" + itemId;
const share = "&share=v1." + "A".repeat(118);
const catalogPath = "data/catalog.json";
const lookupPath = "data/lookup/1c.json";
const chunk = 1024 * 1024;
const limit = 8 * chunk;
const digest = text => createHash("sha512").update(text).digest("hex").slice(0, 64);
const tokenFor = (id, type) => id == null ? "0".repeat(32) :
  createHash("sha256").update(JSON.stringify(["lockr-folder", type, id])).digest("hex").slice(0, 32);

test("plain script and CommonJS clients recognize only canonical Lockr IDs and local wrapper addresses", () => {
  const globals = { TextEncoder, RemovalRegistry: require("../vendor/RemovalRegistry.js"),
    DiscoverHash: require("../vendor/sha512.js") };
  const script = runInNewContext(readFileSync(require.resolve("../source.js"), "utf8") + "\nDiscoverSource", globals);
  for (const address of [hybrid, legacy]) {
    const ref = "epix://" + address + "/?file=" + itemId;
    assert.equal(source.link(address, itemId), ref);
    const host = address === hybrid ? address : "epix-" + address;
    for (const prefix of ["epix://" + address, "http://localhost:42222/" + address, "http://127.0.0.1:50123/" + address,
      "http://[::1]:81/" + address, "https://" + address + ".epix", "https://" + address + ".content.epix",
      "http://" + host + ".localhost:9999"]) {
      const url = prefix + "/?file=" + itemId;
      assert.deepEqual(source.parse(url), { address, itemId });
      assert.deepEqual({ ...script.parse(url) }, { address, itemId });
      assert.equal(source.parse(url + share), null);
    }
  }
});

test("password, private wrapper capabilities, external sites and noncanonical paths never reach the wrapper", async () => {
  const tail = "/" + hybrid + "/?file=" + itemId;
  const bad = [href + share, href + "&wrapper_nonce=secret", href + "#x", href + "&file=" + itemId,
    href.replace(itemId, itemId.toUpperCase()), href.replace(hybrid, hybrid.slice(0, -1) + "0"), href + "\n",
    href.replace("/?", "/./?"), href.replace("/?", "/data/users/?"), href.replace("file=", "%66ile="),
    "http://example.com" + tail, "https://127.0.0.1@remote.org" + tail, "http://localhost.bad" + tail,
    "http://127.0.0.1:65536" + tail, "https://" + hybrid + ".epix.example/?file=" + itemId,
    "http://" + hybrid + ".localhost" + tail, "epix://1BoatSLRHtKNngkdXEeobR76b53LETtpyT/?file=" + itemId, null, {}];
  for (const value of bad) {
    assert.equal(source.parse(value), null);
    await assert.rejects(source.inspect(assert.fail, value), /public Lockr file/);
  }
  assert.throws(() => source.link(hybrid, "../file"));
  assert.throws(() => source.link(legacy.toUpperCase(), itemId));
});

// The stub serves signed JSON documents only. No payload, thumbnail,
// unrelated folder or extra lookup path has a response.
function fixture({ layout = 3, name = "Clip.mp4", type, size = 2 ** 40, indexed = true,
  folder = "a".repeat(32), object, address = hybrid, privateFolder = false, sha512 = digest("file") } = {}) {
  const token = tokenFor(folder, privateFolder ? "encrypted" : "public");
  const page = "data/folders/" + token + ".json";
  const parent = { id: "b".repeat(32), name: "Gallery", parent: null };
  const folders = folder ? [parent, { id: folder, parent: parent.id, name: "Été" }] : [];
  const entry = { id: itemId, name, type, size, folder, object,
    thumbnail: { id: "3".repeat(32), size: 400, sha512: digest("unrequested") } };
  const root = { address, merged_type: "EpixLockr", files: {}, files_optional: {}, includes: {} };
  const docs = new Map();
  const calls = [];
  const declared = (path, data) => {
    const raw = JSON.stringify({version: 1, ...data});
    docs.set(path, raw);
    const fields = path === catalogPath ? root.files : root.files_optional;
    fields[path] = {size: Buffer.byteLength(raw), sha512: digest(raw)};
  };
  function update(changes) {
    Object.assign(entry, changes);
    if (indexed) declared(page, { files: [entry] });
    else declared(catalogPath, { files: [entry], folders });
  }
  if (indexed) {
    declared(catalogPath, { indexed, folders, pages: [token], files: [] });
    declared(lookupPath, { locations: { [itemId]: token } });
  }

  const locator = object ?? itemId;
  const parts = "data/objects/" + locator + "/";
  const dir = layout === 4 ? "data/public/objects/" + locator.slice(0, 2) + "/" :
    folder ? "data/public/Gallery/Été/" : "data/public/";
  const filename = layout === 4 ? locator + ".bin" : name;
  const manifest = dir + "content.json";
  function pin(changes) {
    const raw = JSON.stringify({ address, inner_path: manifest, files: {},
      files_optional: { [filename]: {size, sha512} }, ...changes });
    docs.set(manifest, raw);
    root.includes[manifest] = { optional_page: true, files_allowed: "^$", includes_allowed: false, page_sha512: digest(raw) };
  }
  if (layout) {
    update({layout, sha512});
    pin();
  } else {
    update({});
    for (let i = 0; i < Math.ceil(size / chunk); i++) {
      root.files_optional[parts + i + ".bin"] = {size: Math.min(chunk, size - i * chunk), sha512: digest("part" + i)};
    }
  }

  const prefix = "cors-" + address + "/";
  async function call(cmd, params) {
    if (cmd === "corsPermission") {
      assert.deepEqual(params, [address]);
      calls.push(cmd);
      return "ok";
    }
    assert.ok(params.inner_path.startsWith(prefix));
    const path = params.inner_path.slice(prefix.length);
    calls.push(cmd + " " + path);
    if (path === "content.json") {
      assert.equal(cmd, "fileGet");
      assert.equal(params.required, calls.length === 2);
      assert.equal(params.max_bytes, limit);
      return JSON.stringify(root);
    }
    assert.ok(docs.has(path), "Unexpected file request for " + path);
    const metadata = (root.files[path] || root.files_optional[path]);
    assert.equal(params.max_bytes, path === manifest ? limit : metadata.size);
    if (cmd === "fileNeed") return "ok";
    assert.equal(cmd, "fileGet");
    assert.equal(params.required, false);
    return docs.get(path);
  }
  const inspect = () => source.inspect(call, source.link(address, itemId));
  return { root, declared, docs, update, calls, call, inspect, manifest, filename, folder, folders, page, token, parts, entry, pin };
}

test("a large public file uses one lookup, one public folder and one pinned metadata page", async () => {
  const f = fixture();
  const portable = "http://localhost:8899/" + hybrid + "/?file=" + itemId;
  assert.deepEqual(await source.inspect(f.call, portable), {
    address:hybrid, itemId, name:"Clip.mp4", type:"video/mp4", size:2 ** 40, revision:digest("file"), creator:null
  });
  const pages = [catalogPath, lookupPath, f.page, f.manifest];
  assert.deepEqual(f.calls, ["corsPermission", "fileGet content.json",
    ...pages.flatMap(path => ["fileNeed " + path, "fileGet " + path]), "fileGet content.json"]);
});

test("archives, PDFs and arbitrary binary objects return plain metadata without a viewer", async () => {
  for (const [name, layout, type, explicit] of [
    ["press.ZIP", 3, "application/zip"], ["readme.pdf", 3, "application/pdf"],
    ["report.docx", 4, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", true],
    ["raw.dng", 4, "application/octet-stream"], ["stored.bin", 4, "application/octet-stream"]
  ]) {
    const f = fixture({name, layout, folder:null, type:explicit ? type : undefined,
      object:layout === 4 && name !== "stored.bin" ? "6".repeat(32) : undefined});
    assert.equal((await f.inspect()).type, type);
    assert.ok(f.calls.includes("fileGet " + f.manifest));
  }
});

test("the signed content digest survives renames and metadata changes but follows a new file", async () => {
  const before = await fixture().inspect();
  const rename = await fixture({name: "Renamed.mp4"}).inspect();
  const replace = await fixture({sha512: digest("different file")}).inspect();
  assert.equal(before.revision, rename.revision);
  assert.notEqual(before.revision, replace.revision);
  assert.equal(replace.revision, digest("different file"));
});

test("legacy revisions bind every ordered declaration without fetching any chunk", async () => {
  const options = {address:legacy, layout:null, size:chunk * 2 + 10, indexed:false, folder:null};
  const f = fixture(options);
  const initial = await f.inspect();
  const parts = [[chunk, digest("part0")], [chunk,digest("part1")], [10,digest("part2")]];
  assert.equal(initial.revision, digest(JSON.stringify(parts)));
  assert.deepEqual(f.calls, ["corsPermission", "fileGet content.json", "fileNeed " + catalogPath,
    "fileGet " + catalogPath, "fileGet content.json"]);
  const changed = fixture({...options, indexed:true});
  changed.root.files_optional[changed.parts + "0.bin"].sha512 = digest("part1");
  changed.root.files_optional[changed.parts + "1.bin"].sha512 = digest("part0");
  assert.notEqual((await changed.inspect()).revision, initial.revision);
  for (const damage of [{size: 11}, {sha512: "bad"}]) {
    const broken = fixture(options);
    Object.assign(broken.root.files_optional[broken.parts + "2.bin"], damage);
    await assert.rejects(broken.inspect(), /Invalid/);
  }
});

test("abort and permission denial stop immediately without any subsequent requests", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(source.inspect(assert.fail, href, controller.signal), {name: "AbortError"});
  await assert.rejects(source.inspect(async cmd => {
    assert.equal(cmd,"corsPermission");
    return "denied";
  }, href), /not granted/);
  const f = fixture();
  const active = new AbortController();
  await assert.rejects(source.inspect(async (cmd, params) => {
    const result = await f.call(cmd, params);
    if (cmd === "fileNeed") active.abort();
    return result;
  }, href, active.signal), {name: "AbortError"});
  assert.deepEqual(f.calls, ["corsPermission", "fileGet content.json", "fileNeed " + catalogPath]);
});

test("private tokens are rejected before fetching the private page, and sealed root entries stay private", async () => {
  const hidden = fixture({privateFolder:true});
  await assert.rejects(hidden.inspect(), /not publicly listed/);
  assert.equal(hidden.calls.at(-1), "fileGet " + lookupPath);
  for (const fields of [{envelope: null}, {sealed: "protected"}, {auxiliary: "8".repeat(32)}]) {
    const f = fixture({folder:null});
    f.update({...fields, name:"private filename"});
    await assert.rejects(f.inspect(), error => !error.message.includes("private filename") && /not publicly/.test(error.message));
    assert.equal(f.calls.at(-1), "fileGet " + f.page);
  }
});

test("only a signed personal Lockr can select a public page and a unique file", async () => {
  for (const modify of [
    f => { f.root.address = legacy; }, f => { f.root.lockr_manager = true; },
    f => { f.root.merged_type = "EpixLockrIndex"; }, f => { delete f.root.merged_type; },
    f => { f.root.files[catalogPath].size = limit + 1; },
    f => { f.root.files_optional[catalogPath] = f.root.files[catalogPath]; },
    f => { f.root.files[lookupPath] = f.root.files_optional[lookupPath]; },
    f => { f.declared(lookupPath, { locations: {[itemId]: "../../a"} }); },
    f => { f.declared(f.page, { files: [f.entry, f.entry] }); },
    f => { f.update({folder:null}); }, f => { f.update({path:"data/public/other.mp4"}); },
    f => { f.update({layout: "4"}); }, f => { f.update({object: "../../escape"}); },
    f => { f.update({name:"abc" + share}); }, f => { f.update({name:"../private.mp4"}); },
    f => { f.update({name:"x\u202eexe.mp4"}); }, f => { f.update({size: Number.MAX_SAFE_INTEGER + 1}); }
  ]) {
    const f = fixture();
    modify(f);
    await assert.rejects(f.inspect(), /Invalid|personal|not publicly/);
    assert.ok(!f.calls.some(call => call.includes("data/public/")));
  }
});

test("metadata is pinned at every step and cannot mix revisions during a sync", async () => {
  const one = fixture();
  for (const path of [catalogPath, lookupPath, one.page, one.manifest]) {
    const f = fixture();
    f.docs.set(path, f.docs.get(path).replace("version", "Version").replace("address","Address"));
    await assert.rejects(f.inspect(), /changed/);
  }
  const f = fixture();
  await assert.rejects(source.inspect(async (cmd, params) => {
    const raw = await f.call(cmd, params);
    if (cmd === "fileGet" && params.inner_path.endsWith(f.manifest)) f.root.modified = 200;
    return raw;
  },href), /changed/);
});

test("a signed child page must belong to this authority, with a matching optional declaration", async () => {
  for (const mutate of [
    f => { f.root.includes[f.manifest].includes_allowed = true; },
    f => { f.root.includes[f.manifest].files_allowed = ".*"; },
    f => { delete f.root.includes[f.manifest].page_sha512; },
    f => f.pin({address:legacy}), f => f.pin({inner_path:"data/public/content.json"}),
    f => f.pin({files:{[f.filename]:{}}}),
    f => f.pin({files_optional:{[f.filename]:{size:8,sha512:f.entry.sha512}}}),
    f => f.pin({files_optional:{[f.filename]:{size:f.entry.size,sha512:digest("other")}}})
  ]) {
    const f = fixture();
    mutate(f);
    await assert.rejects(f.inspect(), /Invalid|changed/);
  }
});

const proof = { v: 1, xid: "artist.epix", author: legacy, signature: Buffer.alloc(65, 1).toString("base64") };
const xidProof = { ...proof, v: 2, kind: "xid" };
const walletProof = { v: 2, kind: "wallet", account: "0x" + "ab".repeat(20), signature: "0x" + "12".repeat(64) + "1b" };
const linkedKey = { address: legacy, active: true, revoked_at: 0, revoked_at_time: 0 };
const snapshot = { name: "artist", tld: "epix", identities: [linkedKey] };

// Match the precise signed bytes, independent of Discover's type inference.
function attributed(options, creator = proof) {
  const f = fixture(options);
  f.update({ creator });
  const requests = [];
  const inspect = (overrides, signal) => source.inspect((cmd, params) => {
    if (!["ecdsaVerify", "xidResolveName", "creatorVerify"].includes(cmd)) return f.call(cmd, params);
    requests.push([cmd, params]);
    if (overrides?.[cmd]) return overrides[cmd](params);
    return cmd === "xidResolveName" ? snapshot : true;
  }, source.link(f.root.address, itemId), signal);
  return { ...f, requests, inspect };
}

test("a creator signs the exact public file metadata under an active xID", async () => {
  for (const [layout, indexed, type] of [[3, true, "video/mp4"], [4, false, undefined]]) {
    const f = attributed({ layout, indexed, type });
    const result = await f.inspect();
    const signed = JSON.stringify(["Epix Lockr file creator", 1, hybrid, itemId, digest("file"),
      2 ** 40, "Clip.mp4", type || "", proof.xid, legacy]);
    assert.deepEqual(f.requests, [
      ["ecdsaVerify", [signed, legacy, proof.signature]], ["xidResolveName", [proof.xid]]
    ]);
    assert.deepEqual(result.creator, proof);
    assert.equal(result.type, "video/mp4");
    assert.equal(f.calls.at(-1), "fileGet content.json");
  }
});

test("wallet and xID verification use the same public Lockr subject without extra grants", async () => {
  for (const [creator, layout, indexed, type] of [[walletProof, 3, true, "video/mp4"], [xidProof, 4, false, undefined]]) {
    const f = attributed({ layout, indexed, type, name: "Été.mp4" }, creator);
    const result = await f.inspect();
    const revision = createHash("sha256").update(JSON.stringify([
      "public", digest("file"), 2 ** 40, "Été.mp4", type || ""
    ])).digest("hex");
    const subject = { source: hybrid, scope: "epix-lockr-file-v1", id: itemId, revision };
    assert.deepEqual(f.requests, [["creatorVerify", { subject, proof: creator }]]);
    assert.deepEqual(result.creator, creator);
    assert.ok(Object.isFrozen(result.creator));
    assert.equal(result.type, "video/mp4");
    assert.equal(f.calls.filter(cmd => cmd === "corsPermission").length, 1);
    assert.equal(f.calls.at(-1), "fileGet content.json");
  }
});

test("ambiguous or malformed v2 claims are discarded before verification", async () => {
  const cases = [
    { v: "2" }, { v: 1 }, { v: 3 }, { kind: "xid" }, { kind: "other" }, { xid: proof.xid },
    { account: "0x" + "Ab".repeat(20) }, { account: "0x" + "0".repeat(40) },
    { account: walletProof.account.slice(0, -1) }, { account: [walletProof.account] },
    { signature: walletProof.signature.slice(2) }, { signature: "0x" + "Ab".repeat(65) }, { signature: proof.signature }
  ].map(change => ({ ...walletProof, ...change }));
  cases.push({ ...xidProof, account: walletProof.account }, { ...xidProof, kind: "wallet" },
    { ...xidProof, author: hybrid }, { ...xidProof, signature: walletProof.signature },
    { ...xidProof, signature: "B".repeat(87) + "=" });
  for (const creator of cases) {
    const f = attributed({}, creator);
    assert.equal((await f.inspect()).creator, null);
    assert.deepEqual(f.requests, []);
  }
});

test("failed v2 verification never falls back or blocks the public file", async () => {
  for (const creator of [walletProof, xidProof]) {
    for (const reply of [false, "true", { error: "unsupported" }, { valid: true }, null, new Error("offline")]) {
      const f = attributed({}, creator);
      const result = await f.inspect({ creatorVerify: () => reply instanceof Error ? Promise.reject(reply) : reply });
      assert.equal(result.creator, null);
      assert.equal(result.revision, digest("file"));
      assert.deepEqual(f.requests.map(([cmd]) => cmd), ["creatorVerify"]);
    }
  }
});

test("a copied wallet proof binds to the source, digest, size, name and stored media type", async () => {
  const original = attributed({}, walletProof);
  await original.inspect();
  const signed = original.requests[0][1].subject;
  const creatorVerify = ({ subject }) => subject.source === signed.source && subject.revision === signed.revision;
  for (const changes of [
    { address: legacy }, { sha512: digest("new") }, { size: 400 }, { name: "Rename.mp4" }, { type: "video/mp4" }
  ]) {
    const f = attributed(changes, walletProof);
    assert.equal((await f.inspect({ creatorVerify })).creator, null);
    assert.equal(f.requests.length, 1);
  }
});

test("copying a valid creator proof onto a different source or revision cannot carry verification over", async () => {
  const original = attributed();
  await original.inspect();
  const signed = original.requests[0][1][0];
  const ecdsaVerify = ([payload]) => payload === signed;
  for (const changed of [
    { address: legacy }, { sha512: digest("new") }, { size: 400 }, { name: "Rename.mp4" }, { type: "video/mp4" }
  ]) {
    const f = attributed(changed);
    assert.equal((await f.inspect({ ecdsaVerify })).creator, null);
    assert.equal(f.requests.length, 1);
  }
});

test("malformed claims and legacy entries cannot initiate identity requests", async () => {
  const cases = [
    { v: 2 }, { extra: "" }, { xid: "other.tld" }, { xid: ["artist.epix"] }, { xid: "artist.epix " },
    { author: hybrid }, { author: legacy.slice(0, -1) + "q" }, { signature: "invalid" }
  ].map(change => attributed({}, { ...proof, ...change }));
  cases.push(attributed({}, null), attributed({ type: [] }), attributed({layout: null, size: 8}));
  for (const f of cases) {
    assert.equal((await f.inspect()).creator, null);
    assert.deepEqual(f.requests, []);
  }
});

test("failed signature checks cannot prompt xID lookups or block reading a public file", async () => {
  for (const ecdsaVerify of [() => false, () => "true", () => Promise.reject(new Error("offline"))]) {
    const f = attributed();
    const result = await f.inspect({ ecdsaVerify });
    assert.equal(result.creator, null);
    assert.equal(result.revision, digest("file"));
    assert.deepEqual(f.requests.map(([cmd]) => cmd), ["ecdsaVerify"]);
  }
});

test("missing, inactive, duplicate, revoked and mismatched signers stay unverified", async () => {
  const invalid = [
    { error: "unavailable" }, { name: "other" }, { tld: "other" }, { identities: [] },
    { identities: [linkedKey, linkedKey] }, { identities: [linkedKey, null] },
    ...[{ active: false }, { active: 1 }, { revoked_at: 1 }, { revoked_at_time: 1 },
      { revoked_at_time: undefined }, { address: "epix1qgpqyqszqgpqyqszqgpqyqszqgpqyqszkufwp3" }]
      .map(change => ({ identities: [{ ...linkedKey, ...change }] }))
  ];
  for (const change of invalid) {
    const result = await attributed().inspect({ xidResolveName: () => ({ ...snapshot, ...change }) });
    assert.equal(result.creator, null);
  }
  const result = await attributed().inspect({ xidResolveName: () => Promise.reject(new Error("offline")) });
  assert.equal(result.creator, null);
});

test("a cancellation or a signed root change during creator verification discards the check", async () => {
  const controller = new AbortController();
  const first = attributed();
  await assert.rejects(first.inspect({ ecdsaVerify() {
    controller.abort();
    return true;
  } }, controller.signal), { name: "AbortError" });
  assert.equal(first.requests.length, 1);
  const second = attributed();
  await assert.rejects(second.inspect({ xidResolveName() {
    second.root.modified = 10;
    return snapshot;
  } }), /changed/);
  const wallet = attributed({}, walletProof);
  await assert.rejects(wallet.inspect({ creatorVerify() {
    wallet.root.modified = 11;
    return true;
  } }), /changed/);
});
