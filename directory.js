"use strict";

// Only EpixNet supplies verified signers, clocks and vote tallies. A search
// never resolves a source link, requests a grant or fetches a thumbnail.
const Discover = (() => {
  const registry = typeof RemovalRegistry !== "undefined" ? RemovalRegistry : require("./vendor/RemovalRegistry.js");
  const targets = "epix-xite-removal-v1";
  const reasons = Object.freeze({ keep: "Keep listed", malware: "Malware", abuse: "Abuse or exploitation", scam: "Scam or phishing" });
  const stale = "This listing changed. Refresh the directory and try again.";
  const unavailable = "This directory needs an EpixNet version with community item listings and voting.";
  const allowedFields = ["version", "name", "size", "type", "revision", "title", "description"];
  const isAddress = value => typeof value === "string" && value.startsWith("epix1") && registry.normalizeAddress(value) === value;
  const isName = value => typeof value === "string" && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.epix$/.test(value);
  const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  const isId = value => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
  const sourceKey = address => registry.targetKey(targets, "address", address);
  const fileKey = (address, itemId) => registry.targetKey(targets, "item", { address, itemId });
  const validText = (s, max) => typeof s === "string" && s.length <= max &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s) && !/(?:[?&]share=|v1\.[\w-]{117}[AQgw]|epix:\/\/|https?:\/\/)/i.test(s);

  function check(ok, message = unavailable) {
    if (!ok) throw new Error(message);
  }

  function validMetadata(value) {
    if (!value || typeof value !== "object" || Object.keys(value).length !== allowedFields.length ||
        !allowedFields.every(key => Object.hasOwn(value, key))) return false;
    return value.version === 1 && digest(value.revision) && Number.isSafeInteger(value.size) && value.size > 0 &&
      validText(value.name, 255) && value.name.trim() && !/[\\/]/.test(value.name) &&
      typeof value.type === "string" && /^[a-z0-9.+_-]{1,50}\/[a-z0-9.+_-]{1,100}$/.test(value.type) &&
      validText(value.title, 120) && !!value.title.trim() && validText(value.description, 600);
  }

  function kind(type) {
    if (type === "application/pdf") return "pdf";
    if (["application/zip", "application/x-zip-compressed", "application/x-7z-compressed",
      "application/gzip", "application/x-tar", "application/vnd.rar"].includes(type)) return "archive";
    const group = type.split("/")[0];
    return ["video", "audio", "image"].includes(group) ? group : "file";
  }

  function actor(site) {
    const address = site?.address;
    check(isAddress(address) && site.content?.address === address);
    const policy = site.content.settings?.communityIndex;
    check(policy?.version === 1 && policy.itemListings === true && policy.submissions === "xid" && policy.minimum === 10 && policy.percent === 75);
    const { xid_directory: name, auth_address: signer, cert_user_id: cert } = site;
    const linked = isName(name) && isAddress(signer) && signer.length === 43 && cert === name.slice(0, -5) + "@xid.epix";
    const title = site.content.title;
    const label = validText(title, 80) && title.trim() ? title : "Directory";
    return { address, label, name: linked ? name : null, signer: linked ? signer : null };
  }

  function sameActor(before, after) {
    check(before && after && before.address === after.address && before.name === after.name &&
      before.signer === after.signer, "The directory or selected xID changed. Start again.");
  }

  function ballots(input) {
    check(input && typeof input === "object" && !Array.isArray(input));
    const counts = new Map();
    for (const [key, row] of Object.entries(input)) {
      check(digest(key) && Number.isSafeInteger(row?.remove) && Number.isSafeInteger(row.total) &&
        row.remove >= 0 && row.total >= row.remove && row.total <= 2048 && typeof row.removed === "boolean" &&
        (row.own === null || Object.hasOwn(reasons, row.own)));
      check(row.removed || row.remove < 10 || row.remove * 4 < row.total * 3);
      counts.set(key, row);
    }
    return counts;
  }

  function project(result, user) {
    check(result?.version === 1 && result.itemVotes === true && result.itemListings === true &&
      result.minimum === 10 && result.percent === 75 && Array.isArray(result.entries) && result.entries.length <= 8192);
    const { moderation = true, canSetModeration = false } = result;
    check(typeof moderation === "boolean" && typeof canSetModeration === "boolean");
    const counts = ballots(result.counts);
    const rows = [];
    const sources = new Map();
    for (const entry of result.entries) {
      if (entry?.slot !== "listing" || !isId(entry.itemId) || !validMetadata(entry.value)) continue;
      const { key, address, itemId, xid, clock } = entry;
      check(isAddress(address) && fileKey(address, itemId) === key && isName(xid) &&
        Number.isSafeInteger(clock) && clock > 0 && clock <= 8640000000000000);
      if (!sources.has(address)) sources.set(address, sourceKey(address));
      const parent = sources.get(address);
      if (counts.get(parent)?.removed || counts.get(key)?.removed) continue;
      rows.push(Object.freeze({ ...entry.value, key, address, itemId, xid, clock, parent, kind: kind(entry.value.type) }));
    }
    rows.sort((a, b) => b.clock - a.clock || a.key.localeCompare(b.key) || a.xid.localeCompare(b.xid));
    return { rows, counts, user, moderation, canSetModeration };
  }

  // One result per file. Apply the publisher filter first so a second
  // listing never prevents someone from managing their own submission.
  function search(state, filter = {}) {
    const query = (filter.text || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    const found = new Map();
    for (const row of state.rows) {
      if (found.has(row.key) || (filter.mine && row.xid !== state.user.name)) continue;
      if (filter.publisher && row.xid !== filter.publisher) continue;
      if (filter.source && row.address !== filter.source) continue;
      if (filter.kind && row.kind !== filter.kind) continue;
      const text = [row.title, row.name, row.description, row.xid, row.address].join(" ").toLowerCase();
      if (query.every(term => text.includes(term))) found.set(row.key, row);
    }
    const total = found.size;
    const pages = Math.max(1, Math.ceil(total / 12));
    const page = Math.min(pages, Math.max(1, filter.page || 1));
    const start = (page - 1) * 12;
    return { rows: [...found.values()].slice(start, start + 12), total, pages, page, start };
  }

  function allowed(counts, address, itemId) {
    check(isAddress(address) && isId(itemId), "Choose a public Lockr file.");
    check(!counts.get(sourceKey(address))?.removed && !counts.get(fileKey(address, itemId))?.removed,
      "This file or source was removed from this directory.");
  }

  function reviewed(current, previous) {
    check(["address", "itemId", "name", "size", "type", "revision"].every(key => current[key] === previous[key]),
      "The file has changed since review. Ask the publisher to update this listing.");
  }

  class Directory {
    #prepared = new WeakMap();

    constructor(call, source) {
      this.call = call;
      this.source = source;
    }

    async read(signal) {
      const before = actor(await this.call("siteInfo"));
      signal?.throwIfAborted();
      const result = await this.call("communityIndexList", {});
      sameActor(before, actor(await this.call("siteInfo")));
      signal?.throwIfAborted();
      return project(result, before);
    }

    async #current(user, signal, selected) {
      const state = await this.read(signal);
      sameActor(user, state.user);
      if (selected) {
        check(state.rows.some(row => row.key === selected.key && row.xid === selected.xid &&
          row.clock === selected.clock && allowedFields.every(key => row[key] === selected[key]) &&
          row.address === selected.address && row.itemId === selected.itemId), stale);
      }
      return state;
    }

    async #write(user, command, params, signal) {
      check(user.name, "Select a linked xID first.");
      sameActor(user, actor(await this.call("siteInfo")));
      signal?.throwIfAborted();
      const result = await this.call(command, params);
      check(result === "ok", "Could not confirm the change. Refresh the directory before retrying.");
    }

    async prepare(user, href, signal) {
      check(user.name, "Select a linked xID first.");
      const ref = this.source.parse(href);
      check(ref, "Select one public Lockr link without a password or extra parameters.");
      const state = await this.#current(user, signal);
      allowed(state.counts, ref.address, ref.itemId);
      const file = await this.source.inspect(this.call, href, signal);
      check(ref.address === file.address && ref.itemId === file.itemId, stale);
      const next = await this.#current(user, signal);
      allowed(next.counts, file.address, file.itemId);
      const key = fileKey(file.address, file.itemId);
      const own = next.rows.find(row => row.xid === user.name && row.key === key);
      const draft = Object.freeze({ ...file, title: own?.title ?? file.name.slice(0, 120), description: own?.description ?? "" });
      this.#prepared.set(draft, { user, href, clock: own?.clock });
      return draft;
    }

    metadata(file, title, description) {
      const { name, size, type, revision } = file;
      const value = { version: 1, name, size, type, revision, title: title.trim(), description: description.trim() };
      check(validMetadata(value), "Use a short title and plain text without links, passwords or line breaks.");
      return value;
    }

    async publish(draft, title, description, signal) {
      const review = this.#prepared.get(draft);
      check(review, "Review this file first.");
      this.#prepared.delete(draft);
      const { user, href, clock } = review;
      const { address, itemId } = draft;
      const value = this.metadata(draft, title, description);
      sameActor(user, actor(await this.call("siteInfo")));
      signal?.throwIfAborted();
      const file = await this.source.inspect(this.call, href, signal);
      reviewed(file, draft);
      check(["v", "kind", "account", "xid", "author", "signature"].every(key => file.creator?.[key] === draft.creator?.[key]),
        "Creator verification changed. Check the file again before publishing.");
      const state = await this.#current(user, signal);
      allowed(state.counts, address, itemId);
      const key = fileKey(address, itemId);
      check(state.rows.find(row => row.key === key && row.xid === user.name)?.clock === clock, stale);
      return this.#write(user, "communityIndexPut", { address, itemId, slot: "listing", value }, signal);
    }

    async withdraw(user, row, signal) {
      check(user.name === row.xid, "Only the publishing xID can withdraw this listing.");
      await this.#current(user, signal, row);
      return this.#write(user, "communityIndexPut", { address: row.address, itemId: row.itemId, slot: "listing", value: null }, signal);
    }

    async setModeration(snapshot, enabled, signal) {
      const expected = snapshot.moderation;
      check(snapshot.canSetModeration && typeof enabled === "boolean" && enabled !== expected,
        "Only the directory owner can change community voting.");
      const current = await this.read(signal);
      check(current.user.address === snapshot.user.address && current.canSetModeration && current.moderation === expected,
        "The directory or voting setting changed. Review the current setting and try again.");
      signal?.throwIfAborted();
      const result = await this.call("communityIndexSetModeration", { enabled, expected });
      check(result === "ok", "EpixNet could not confirm the voting change. Check the current setting before retrying.");

      // The node has already signed the root. Publish even if the dialog closed.
      let published;
      try {
        published = await this.call("sitePublish", { inner_path: "content.json", sign: false });
      } catch {
        published = false;
      }
      check(published === "ok", "Voting setting saved locally. EpixNet could not confirm publication. Publish this Xite again to share the change.");
    }

    async vote(user, row, scope, reason, signal) {
      check(["file", "source"].includes(scope) && Object.hasOwn(reasons, reason), "Choose a vote.");
      const state = await this.#current(user, signal, row);
      check(state.moderation, "Community voting is off in this directory.");
      const key = scope === "file" ? row.key : row.parent;
      check(!state.counts.get(key)?.own, "This xID already voted.");
      const params = { address: row.address, reason };
      if (scope === "file") params.itemId = row.itemId;
      return this.#write(user, "communityIndexVote", params, signal);
    }

    async verify(user, row, signal) {
      await this.#current(user, signal, row);
      const href = this.source.link(row.address, row.itemId);
      const file = await this.source.inspect(this.call, href, signal);
      reviewed(file, row);
      await this.#current(user, signal, row);
      return { href, creator: file.creator };
    }
  }

  return { Directory, actor, sourceKey, fileKey, reasons, project, search, kind };
})();

if (typeof module !== "undefined") module.exports = Discover;
