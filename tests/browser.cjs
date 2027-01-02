"use strict";

// Run with Playwright and Chromium installed. All origins and node replies
// are intercepted. No live node, source Xite or linked identity is used.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { join } = require("node:path");
const { chromium } = require("playwright");
const { fileKey } = require("../directory.js");

const directory = "epix18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adzssg3m5n";
const address = "epix1qgpqyqszqgpqyqszqgpqyqszqgpqyqszkufwp3";
const signer = "epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs";
const manager = "epix18ketw9pqv0lyu9qfclfqf3qmsvge8d9655a8lkhzqxckc0hjvd2qfnkx2a";
const wrapper = "https://127.0.0.1:39471";
const origin = "https://" + directory + ".localhost:39471";
const target = "a".repeat(32), sibling = "b".repeat(32), own = "c".repeat(32);
const digest = text => createHash("sha512").update(text).digest("hex").slice(0, 64);
const imageBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const source = { id: own, name: "Notes.png", size: imageBytes.length, type: "image/png" };
const chunk = "data/objects/" + own + "/0.bin";
const path = "data/catalog.json";
const catalog = JSON.stringify({ version: 1, files: [source] });
const root = JSON.stringify({ address, merged_type: "EpixLockr",
  files: { [path]: { size: Buffer.byteLength(catalog), sha512: digest(catalog) } },
  files_optional: { [chunk]: {size: source.size, sha512: digest(imageBytes)} }
});

function listing(itemId, title) {
  return { itemId, address, key: fileKey(address, itemId), xid: "editor.epix", slot: "listing", clock: Date.UTC(2026, 10, 9),
    value: { version: 1, title, description: "", name: title + ".pdf", size: 1000,
      type: "application/pdf", revision: digest(title) } };
}

function fixture() {
  const site = { address: directory, content: { ...require("../content.json"), address: directory },
    auth_address: signer, xid_directory: "reader.epix", cert_user_id: "reader@xid.epix" };
  const counts = { total: 15, remove: 11, removed: false, own: null };
  const image = listing("d".repeat(32), "Night sky");
  Object.assign(image.value, {name: "Stars.jpg", type: "image/jpeg", size: 835000});
  const state = { version: 1, itemVotes: true, itemListings: true, minimum: 10, percent: 75,
    entries: [listing(target, "File under review"), listing(sibling, "Community guide"), image],
    counts: { [fileKey(address, target)]: counts } };
  const calls = [];
  function call(cmd, params) {
    calls.push([cmd, params]);
    switch (cmd) {
      case "wrapperGetState": return {};
      case "siteInfo": return site;
      case "communityIndexList": return state;
      case "communityIndexSetModeration":
        assert.equal(state.canSetModeration, true);
        assert.deepEqual(params, { enabled: !state.moderation, expected: state.moderation });
        state.moderation = params.enabled;
        return "ok";
      case "sitePublish":
        assert.deepEqual(params, { inner_path: "content.json", sign: false });
        return state.moderation ? "ok" : { error: "Publication unavailable" };
      case "corsPermission":
        assert.deepEqual(params, [address]);
        return "ok";
      case "dirList":
        assert.equal(params.inner_path, "cors-" + address + "/data/objects/" + own);
        return [];
      case "fileNeed":
      case "fileGet":
        if (cmd === "fileGet" && params.inner_path === "cors-" + address + "/content.json") return root;
        if (params.inner_path === "cors-" + address + "/" + chunk) {
          return cmd === "fileNeed" ? "ok" : imageBytes.toString("base64");
        }
        assert.equal(params.inner_path, "cors-" + address + "/" + path);
        return cmd === "fileNeed" ? "ok" : catalog;
      case "communityIndexPut":
        assert.equal(params.itemId, own);
        assert.equal(params.address, address);
        state.entries = state.entries.filter(row => row.itemId !== own);
        if (params.value) state.entries.push({ ...listing(own, ""), value: params.value, xid: site.xid_directory });
        return "ok";
      case "communityIndexVote":
        assert.deepEqual(params, { address, itemId: target, reason: "scam" });
        Object.assign(counts, {total: 16, remove: 12, removed: true, own: "scam"});
        return "ok";
      case "siteClone":
        assert.equal(params.address, directory);
        assert.equal(params.redirect, false);
        return { address: signer };
      default: assert.fail("Unexpected wrapper command " + cmd);
    }
  }
  return { call, calls, site, state, requests: command => calls.filter(([name]) => name === command).map(([,p]) => p) };
}

// Send replies through the real EpixFrame nonce and parent-origin checks.
async function mount(page, node, failures) {
  const html = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>html,body,iframe{margin:0;border:none;width:100%;height:100%;display:block}</style>' +
    '<script>addEventListener("message",async e=>{' +
    'const {cmd,params,id,wrapper_nonce}=e.data;if(e.origin!=="' + origin + '"||wrapper_nonce!=="fixtureNonce")return;' +
    'if(cmd==="innerReady")return e.source.postMessage({cmd:"wrapperOpenedWebsocket",xitePicker:true},e.origin);' +
    'if(cmd==="wrapperOpenPicker"){' +
    'const port=e.ports[0];window.picker=e.data.address;' +
    'port.onmessage=({data})=>{if(data.type==="request"&&!data.files.length)' +
    'port.postMessage({type:"result",links:["epix://' + address + '/?file=' + own + '"]})};' +
    'port.postMessage({type:"ready"});return}' +
    'if(cmd==="wrapperReplaceState")return;' +
    'const result=await window.reply(cmd,params);' +
    'if(cmd==="communityIndexSetModeration")e.source.postMessage({cmd:"setSiteInfo",params:{event:["site_changed"]}},e.origin);' +
    'e.source.postMessage({cmd:"response",to:id,result},e.origin)' +
    '})</script><iframe src="' + origin + '/index.html?wrapper_nonce=fixtureNonce"></iframe>';
  await page.exposeFunction("reply", (cmd, params) => {
    try { return node.call(cmd, params); }
    catch (error) { failures.push(error.message); return {error: "Unexpected request"}; }
  });
  page.on("pageerror", error => failures.push(error.message));
  await page.context().route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === wrapper && url.pathname === "/") return route.fulfill({contentType: "text/html", body: html});
    if (url.origin === origin && /^\/(?:vendor\/)?[\w.-]+\.(html|js|css|svg)$/.test(url.pathname)) {
      return route.fulfill({path: join(__dirname, "..", url.pathname)});
    }
    if (url.pathname === "/favicon.ico") return route.fulfill({status: 204});
    failures.push("Unexpected network request");
    return route.abort();
  });
  await page.goto(wrapper);
  return page.frameLocator("iframe");
}

async function run(page) {
  const node = fixture(), failures = [];
  // Exercise the small-file fallback in this intercepted browser. A blocked
  // service worker cannot claim the simulated wrapper's iframe.
  await page.addInitScript(() => Object.defineProperty(navigator, "serviceWorker", { value: undefined }));
  const frame = await mount(page, node, failures);
  const dialog = frame.getByRole("dialog");
  const search = frame.getByRole("searchbox", {name: "Search files"});
  const card = text => frame.locator("#results article").filter({hasText: text});
  const button = (name, within = frame) => within.getByRole("button", {name, exact: true});
  const sync = policy => page.evaluate(({address, policy}) => {
    const event = policy ? ["updated", true] : ["community_index"];
    const content = policy ? {settings:{communityIndex:policy}} : undefined;
    const update = {cmd:"setSiteInfo", params:{address, event, content}};
    document.querySelector("iframe").contentWindow.postMessage(update, new URL(document.querySelector("iframe").src).origin);
  }, {address:directory, policy});
  const reviewed = card("File under review");
  const guide = card("Community guide");
  const mine = card("Reading list");
  const close = () => button("Close", dialog).click();
  const reviewVote = async row => {
    await button("Details", row).click();
    await button("Vote on file", dialog).click();
    await dialog.getByRole("heading", {name: "Vote on file", exact: true}).waitFor();
  };
  const checkVoteLocation = async row => {
    assert.equal(await frame.locator("#results").getByRole("button", {name:/vote/i}).count(), 0);
    await button("Details", row).click();
    await button("Vote on file", dialog).waitFor();
    await button("Vote on source", dialog).waitFor();
    await close();
  };
  const noReads = () => assert.ok(!node.calls.some(([cmd]) => /^(file|cors)/.test(cmd)));
  const fits = async locator => assert.ok(await locator.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const capture = async stage => {
    const folder = process.env.DISCOVER_SCREENSHOTS;
    if (folder) await page.screenshot({path:join(folder, "discover-" + page.viewportSize().width + "-" + stage + ".png")});
  };

  await reviewed.waitFor();
  await frame.getByText("Community voting on", {exact:true}).waitFor();
  assert.equal(await button("Manage voting").count(), 0);
  await fits(frame.locator("html"));
  await capture("browse");
  await search.fill("guide");
  await reviewed.waitFor({state: "hidden"});
  await guide.waitFor();
  await search.clear();
  await reviewed.waitFor();
  await checkVoteLocation(guide);
  noReads();

  // The browser restores the same document when navigating back.
  const body = frame.locator("body");
  await body.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", {persisted:true})));
  await guide.waitFor({state:"hidden"});
  await body.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", {persisted:true})));
  await guide.waitFor();

  // A pending index update must survive cancelling a draft with Escape.
  await button("Publish a file").click();
  await sync();
  await guide.waitFor({state:"hidden"});
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  await guide.waitFor();
  assert.equal(node.requests("communityIndexPut").length, 0);

  await button("Publish a file").click();
  const input = dialog.getByLabel("Lockr file link");
  const href = "http://localhost:42512/" + address + "/?file=" + own;
  await button("Attach from Lockr", dialog).click();
  await dialog.getByText("1 file attached.").waitFor();
  assert.equal(await input.inputValue(), "epix://" + address + "/?file=" + own);
  assert.equal(await page.evaluate(() => window.picker), manager);
  noReads();
  const secret = "v1." + "A".repeat(118);
  await input.fill(href + "&share=" + secret);
  const check = button("Check file", dialog);
  await check.click();
  await dialog.getByRole("status").and(dialog.locator("#message.error")).waitFor();
  noReads();
  await input.fill(href);
  await check.click();
  await dialog.getByLabel("Title", {exact:true}).fill("Reading list");
  await dialog.getByLabel("Description", {exact:true}).fill("Public notes");
  await sync();
  await guide.waitFor({state:"hidden"});
  assert.equal(await dialog.getByLabel("Title", {exact:true}).inputValue(), "Reading list");
  await button("Review listing", dialog).click();
  assert.equal(node.requests("communityIndexPut").length, 0);
  await fits(dialog);
  await capture("review");
  await button("Publish listing", dialog).click();
  await dialog.waitFor({state:"hidden"});
  await button("My listings").click();
  await mine.waitFor();
  assert.equal(await guide.count(), 0);
  assert.deepEqual(await frame.locator("#publisher option").allTextContents(),
    ["All publishers", "editor.epix", "reader.epix"]);
  assert.equal(node.requests("communityIndexPut")[0].value.name, source.name);
  assert.ok(!JSON.stringify(node.calls).includes(secret));

  await button("Details", mine).click();
  await button("Check and open", dialog).click();
  await dialog.locator(".lockr-card").waitFor();
  assert.equal(await button("Vote on file", dialog).count(), 1);
  await fits(dialog);
  const reads = () => node.requests("fileGet").filter(request => request.inner_path.endsWith(chunk));
  assert.equal(reads().length, 0);
  await dialog.locator(".lockr-toggle").click();
  const preview = dialog.locator("img.lockr-media[src]");
  await preview.waitFor().catch(async error => {
    throw new Error([error.message, ...failures, await dialog.innerText()].join("\n"));
  });
  await preview.evaluate(image => image.decode());
  assert.equal(reads().length, 1);
  assert.equal(await button("Vote on file", dialog).count(), 1);
  await fits(dialog);
  await capture("viewer");
  const open = dialog.getByRole("link", {name:"Open in Lockr"});
  assert.equal(await open.getAttribute("href"), wrapper + "/" + address + "/?file=" + own);
  await sync();
  await dialog.waitFor({state:"hidden"});
  await mine.waitFor();
  assert.equal(await frame.locator("#body a[href]").count(), 0);
  assert.equal(await frame.locator(".lockr-card").count(), 0);

  await button("Details", mine).click();
  await button("Withdraw", dialog).click();
  await button("Withdraw listing", dialog).click();
  await dialog.waitFor({state:"hidden"});
  await mine.waitFor({state:"hidden"});
  assert.equal(node.requests("communityIndexPut")[1].value, null);
  await button("Latest").click();

  // Replace a listing during review. The stale vote must refresh without
  // writing. Only a new vote on the refreshed card changes the tally.
  await reviewVote(reviewed);
  await dialog.locator("select").selectOption("scam");
  node.state.entries.find(row => row.itemId === target).clock++;
  await button("Submit vote", dialog).click();
  await frame.locator("#notice.error").waitFor();
  assert.deepEqual(node.requests("communityIndexVote"), []);
  await reviewVote(reviewed);
  await dialog.getByText("11 to remove · 4 to keep").waitFor();
  await dialog.locator("select").selectOption("scam");
  await fits(dialog);
  await capture("vote");
  await button("Submit vote", dialog).click();
  await dialog.waitFor({state:"hidden"});
  await reviewed.waitFor({state:"hidden"});
  await button("Refresh directory").click();
  await guide.waitFor();
  assert.equal(await reviewed.count(), 0);
  assert.equal(node.requests("communityIndexVote").length, 1);
  await fits(frame.locator("html"));

  // Peer updates carry the signed policy on setSiteInfo. Ordinary sync
  // completions leave open dialogs alone. A real change cancels a stale vote.
  const policy = node.site.content.settings.communityIndex;
  await reviewVote(guide);
  await sync(policy);
  await dialog.locator("select").selectOption("keep");
  node.state.moderation = false;
  await sync({...policy, moderation:false});
  await frame.getByText("Community voting off", {exact:true}).waitFor();
  assert.equal(await dialog.count(), 0);
  assert.equal(await button("Vote", guide).count(), 0);
  assert.equal(node.requests("communityIndexVote").length, 1);
  delete node.state.moderation;
  await sync(policy);
  await checkVoteLocation(guide);

  // Signing the policy uses the clone owner's local key, independently of xID selection.
  delete node.site.cert_user_id;
  Object.assign(node.state, { canSetModeration:true, moderation:true });
  await sync();
  await button("Manage voting").click();
  await button("Turn voting off", dialog).click();
  await frame.getByText("Community voting off", {exact:true}).waitFor();
  await frame.getByRole("status").filter({hasText:"saved locally"}).waitFor();
  await fits(frame.locator("html"));
  await capture("voting-off");
  assert.equal(await reviewed.count(), 0);
  assert.equal(await frame.locator("#results").getByRole("button", {name:/Vote/}).count(), 0);
  assert.doesNotMatch(await guide.innerText(), /votes|to remove|Voted|reported/i);
  await button("Details", guide).click();
  assert.doesNotMatch(await dialog.innerText(), /vote|to remove|reported/i);
  await button("Check and open", dialog).waitFor();
  await close();

  await button("Manage voting").click();
  await button("Turn voting on", dialog).click();
  await frame.getByText("Community voting on", {exact:true}).waitFor();
  await checkVoteLocation(guide);
  assert.equal(await reviewed.count(), 0);
  assert.equal(node.requests("communityIndexSetModeration").length, 2);
  assert.equal(node.requests("sitePublish").length, 2);

  await button("Clone directory").click();
  await button("Create directory", dialog).click();
  const next = dialog.getByRole("link", {name:"Open my directory"});
  assert.equal(await next.getAttribute("href"), wrapper + "/" + signer + "/");
  assert.equal(node.requests("siteClone").length, 1);
  assert.deepEqual(failures, []);
}

function creatorFixture(creator) {
  const node = fixture();
  const version = digest("abc");
  const entry = { id: own, layout: 3, name: "Notes.txt", type: "text/plain", size: 3, sha512: version, creator };
  const manifest = "data/public/content.json";
  const child = JSON.stringify({ address, inner_path: manifest,
    files_optional: { [entry.name]: { size: 3, sha512: version } } });
  const files = JSON.stringify({ version: 1, files: [entry] });
  const signed = JSON.stringify({ address, merged_type: "EpixLockr",
    files: { [path]: { size: Buffer.byteLength(files), sha512: digest(files) } },
    includes: { [manifest]: { optional_page: true, files_allowed: "^$", includes_allowed: false, page_sha512: digest(child) } }
  });
  const docs = new Map([["content.json", signed], [path, files], [manifest, child]]);
  const identity = { address, active: true, revoked_at: 0, revoked_at_time: 0 };
  const call = node.call;
  node.call = (cmd, params) => {
    if (cmd === "creatorVerify") {
      const revision = createHash("sha256").update(JSON.stringify(["public", version, 3, entry.name, entry.type])).digest("hex");
      const subject = { source: address, scope: "epix-lockr-file-v1", id: own, revision };
      assert.deepEqual(params, { subject, proof: creator });
      node.calls.push([cmd, params]);
      return identity.revoked_at === 0;
    }
    if (cmd === "ecdsaVerify") {
      assert.deepEqual(params, [JSON.stringify(["Epix Lockr file creator", 1, address, own,
        version, 3, entry.name, entry.type, creator.xid, address]), address, creator.signature]);
      return true;
    }
    if (cmd === "xidResolveName") {
      assert.deepEqual(params, [creator.xid]);
      node.calls.push([cmd, params]);
      return { name: "artist", tld: "epix", identities: [identity] };
    }
    if (cmd === "fileGet" || cmd === "fileNeed") {
      const inner = params.inner_path.slice(("cors-" + address + "/").length);
      assert.ok(docs.has(inner));
      return cmd === "fileGet" ? docs.get(inner) : "ok";
    }
    return call(cmd, params);
  };
  return { node, identity };
}

async function checkCreator(page, creator) {
  const failures = [];
  const { node, identity } = creatorFixture(creator);
  const name = creator.account ?? creator.xid;
  const verify = creator.v === 1 ? "xidResolveName" : "creatorVerify";
  const frame = await mount(page, node, failures);
  const dialog = frame.getByRole("dialog");
  const button = (name, scope = dialog) => scope.getByRole("button", { name, exact: true });
  const badge = dialog.getByText("Verified creator · " + name, { exact: true });
  await button("Publish a file", frame).click();
  assert.equal(node.requests(verify).length, 0);
  await dialog.getByLabel("Lockr file link").fill("epix://" + address + "/?file=" + own);
  await button("Check file").click();
  await badge.waitFor();
  await button("Review listing").click();
  await badge.waitFor();
  await dialog.getByText(/Publish as reader\.epix/).waitFor();
  await button("Publish listing").click();
  const row = frame.locator("#results article").filter({ hasText: "Notes.txt" });
  await row.waitFor();
  assert.equal(node.requests(verify).length, 2);
  const published = JSON.stringify(node.requests("communityIndexPut"));
  assert.ok(!published.includes(name) && !published.includes(creator.signature));
  assert.ok(!(await row.innerText()).includes(name));
  await button("Details", row).click();
  await dialog.getByText(/Listed by reader\.epix/).waitFor();
  assert.equal(await badge.count(), 0);
  await button("Check and open").click();
  await badge.waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button("Close").click();
  identity.revoked_at = 120;
  await button("Details", row).click();
  await button("Check and open").click();
  await dialog.getByText("No verified creator for this version.", { exact: true }).waitFor();
  await dialog.getByRole("link", { name: "Open in Lockr" }).waitFor();
  assert.ok(!(await dialog.innerText()).includes(name));
  assert.equal(node.requests(verify).length, 4);
  if (creator.v === 2) assert.equal(node.requests("xidResolveName").length, 0);
  assert.deepEqual(failures, []);
}

const originalCreator = { v: 1, xid: "artist.epix", author: address, signature: Buffer.alloc(65, 1).toString("base64") };
const creators = [
  originalCreator,
  { ...originalCreator, v: 2, kind: "xid" },
  { v: 2, kind: "wallet", account: "0x" + "34ab".repeat(10), signature: "0x" + "34".repeat(64) + "1b" }
];

test("Discover through the EpixNet wrapper", async t => {
  const browser = await chromium.launch();
  try {
    for (const [width, height] of [[1366,900],[390,844]]) {
      await t.test(width + " × " + height, async () => {
        const page = await browser.newPage({viewport:{width,height}, isMobile: width < 600, serviceWorkers:"block"});
        page.setDefaultTimeout(5000);
        try { await run(page); }
        finally { await page.close(); }
      });
    }
    for (const creator of creators) {
      await t.test("recheck creator on open for " + (creator.kind || "legacy xID"), async () => {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, serviceWorkers: "block" });
        page.setDefaultTimeout(5000);
        try { await checkCreator(page, creator); }
        finally { await page.close(); }
      });
    }
  } finally { await browser.close(); }
});
