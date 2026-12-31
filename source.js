"use strict";

// Discover inspects signed Lockr metadata. It never resolves a post to an
// arbitrary path, opens a file reader or requests a preview.
const DiscoverSource = (() => {
  const registry = typeof RemovalRegistry !== "undefined" ? RemovalRegistry : require("./vendor/RemovalRegistry.js");
  const hash = typeof DiscoverHash !== "undefined" ? DiscoverHash : require("./vendor/sha512.js");
  const encoder = new TextEncoder();
  const chunk = 1024 * 1024;
  const limit = 8 * chunk;
  const catalogPath = "data/catalog.json";
  const unfiled = "0".repeat(32);
  const invalid = "Invalid signed Lockr metadata.";
  const unavailable = "This file is not publicly listed in the source Lockr.";
  const changed = "This Lockr changed. Check the link again.";
  const record = value => value && typeof value === "object" && !Array.isArray(value);
  const id = value => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
  const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  const valid = address => typeof address === "string" && address.startsWith("epix1") &&
    registry.normalizeAddress(address) === address;

  function check(ok, message = invalid) {
    if (!ok) throw new Error(message);
  }

  function link(address, itemId) {
    check(valid(address) && id(itemId), "Invalid Lockr file link.");
    return "epix://" + address + "/?file=" + itemId;
  }

  // Match the raw token before a URL parser could collapse a path or discard
  // whitespace. Never strip an extra query field, including a password share.
  function localAddress(target) {
    const web = /^https?:\/\/(\[::1\]|[a-z0-9.-]+)(?::(\d{1,5}))?(?:\/(epix1[a-z0-9]{38,58}))?$/.exec(target);
    if (!web || (web[2] && (+web[2] < 1 || +web[2] > 65535))) return null;
    const [, host, , path] = web;
    if (["127.0.0.1", "localhost", "[::1]"].includes(host)) return path;
    if (path) return null;
    const local = /^(epix1[a-z0-9]{58})\.localhost$/.exec(host);
    const legacy = /^epix-(epix1[a-z0-9]{38})\.localhost$/.exec(host);
    const alias = /^(epix1[a-z0-9]{38,58})\.(?:content\.)?epix$/.exec(host);
    return (local || legacy || alias)?.[1];
  }

  function parse(href) {
    if (typeof href !== "string" || href.length > 256) return null;
    const parts = /^([^?#]+)\/\?file=([a-f0-9]{32})$/.exec(href);
    if (!parts) return null;
    const address = parts[1].startsWith("epix://") ? parts[1].slice(7) : localAddress(parts[1]);
    return valid(address) ? { address, itemId: parts[2] } : null;
  }

  function json(raw) {
    try { return JSON.parse(raw); }
    catch { throw new Error(invalid); }
  }

  function declaration(info, max = Number.MAX_SAFE_INTEGER) {
    check(record(info) && Number.isSafeInteger(info.size) && info.size > 0 && info.size <= max && digest(info.sha512));
    return info;
  }

  function optional(root, path, max) {
    check(!Object.hasOwn(root.files, path));
    return declaration(root.files_optional?.[path], max);
  }

  // A bounded Cors root read returns the node's accepted signed manifest.
  // Pin every response to it, including pages already present on disk.
  function metadata(call, address, signal) {
    async function request(command, path, options) {
      signal?.throwIfAborted();
      const result = await call(command, { inner_path: "cors-" + address + "/" + path, ...options });
      signal?.throwIfAborted();
      return result;
    }
    async function root(required) {
      const raw = await request("fileGet", "content.json", { required, max_bytes: limit });
      check(typeof raw === "string" && raw.length <= limit && encoder.encode(raw).length <= limit,
        "Signed Lockr manifest unavailable.");
      return raw;
    }
    async function read(path, sha512, size) {
      const max_bytes = size ?? limit;
      check(await request("fileNeed", path, { max_bytes }) === "ok", unavailable);
      const raw = await request("fileGet", path, { required: false, max_bytes });
      check(typeof raw === "string" && raw.length <= max_bytes, changed);
      const bytes = encoder.encode(raw);
      check(bytes.length <= max_bytes && (size === undefined || bytes.length === size), changed);
      check(hash.sha512(bytes) === sha512, changed);
      return json(raw);
    }
    return { root, read };
  }

  function directory(raw, address) {
    const root = json(raw);
    check(root?.address === address && root.merged_type === "EpixLockr" && !root.lockr_manager,
      "Choose a personal Epix Lockr.");
    check(!Object.hasOwn(root, "inner_path") || root.inner_path === "content.json");
    check(record(root.files) && (!Object.hasOwn(root, "files_optional") || record(root.files_optional)));
    check(!Object.hasOwn(root.files_optional || {}, catalogPath));
    return root;
  }

  function title(name, max) {
    return typeof name === "string" && name.length <= max && !["", ".", ".."].includes(name.trim()) &&
      !/[\\/<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name) &&
      !/(?:[?&]share=|v1\.[\w-]{117}[AQgw])/i.test(name);
  }

  function foldersOf(catalog) {
    const list = Object.hasOwn(catalog, "folders") ? catalog.folders : [];
    check(Array.isArray(list) && list.length <= 100000);
    const folders = new Map();
    for (const folder of list) {
      check(id(folder?.id) && !folders.has(folder.id) && (folder.parent === null || id(folder.parent)));
      check(title(folder.name, 60));
      folders.set(folder.id, folder);
    }
    return folders;
  }

  function ancestors(folders, folder) {
    const names = [];
    while (folder !== null) {
      const current = folders.get(folder);
      check(current && names.length < 8);
      names.unshift(current.name);
      folder = current.parent;
    }
    return names;
  }

  function selected(page, itemId, max) {
    check(page?.version === 1 && Array.isArray(page.files) && page.files.length <= max);
    const matches = page.files.filter(row => row?.id === itemId);
    check(matches.length === 1, unavailable);
    const entry = matches[0];
    check(!["envelope", "sealed", "auxiliary"].some(key => Object.hasOwn(entry, key)), unavailable);
    check(!Object.hasOwn(page.auxiliary || {}, itemId), unavailable);
    check(!Object.hasOwn(entry, "path") && title(entry.name, 255));
    check(Number.isSafeInteger(entry.size) && entry.size > 0);
    check(!Object.hasOwn(entry, "object") || id(entry.object));
    return entry;
  }

  // Match Lockr's public folder token before requesting a page. A lookup
  // can also point to a private token which the publisher never named.
  function publicFolder(folders, token) {
    if (token === unfiled) return null;
    for (const folder of folders.keys()) {
      if (hash.digest(JSON.stringify(["lockr-folder", "public", folder])).slice(0, 32) === token) return folder;
    }
    throw new Error(unavailable);
  }

  async function indexed(catalog, folders, root, itemId, read) {
    check(Array.isArray(catalog.files) && !catalog.files.length && !catalog.access && !catalog.memberships);
    const pages = catalog.pages;
    check(Array.isArray(pages) && pages.length <= 100000 && pages.every(id) && new Set(pages).size === pages.length);
    async function page(path) {
      const info = optional(root, path, limit);
      return read(path, info.sha512, info.size);
    }
    const lookup = await page("data/lookup/" + itemId.slice(0, 2) + ".json");
    check(lookup?.version === 1 && record(lookup.locations));
    const token = lookup.locations[itemId];
    check(id(token) && pages.includes(token), unavailable);
    const folder = publicFolder(folders, token);
    const entry = selected(await page("data/folders/" + token + ".json"), itemId, 4096);
    check((entry.folder ?? null) === folder);
    return entry;
  }

  const passive = new Set([
    "png", "jpg", "jpeg", "webp", "avif", "gif", "bmp", "tif", "tiff", "ico", "heic", "heif",
    "mp3", "m4a", "aac", "ogg", "oga", "opus", "wav", "flac", "webm", "mp4", "m4v", "mov",
    "ogv", "mkv", "avi", "pdf", "zip", "7z", "tar", "gz", "bz2", "xz", "rar", "txt", "md", "csv", "tsv", "bin"
  ]);

  function segment(name) {
    check(name === name.trim() && !name.startsWith(".") && !name.endsWith(".") && !/[:*?"|]/u.test(name));
    check(name.toLowerCase() !== "content.json" && encoder.encode(name).length <= 255);
    check(!/^(con|prn|aux|nul|conin\$|conout\$|git~1|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name));
    return name;
  }

  function destination(entry, names) {
    if (entry.layout === 4) {
      const object = entry.object ?? entry.id;
      return { dir: "data/public/objects/" + object.slice(0, 2) + "/", filename: object + ".bin" };
    }
    check(entry.layout === 3 && !Object.hasOwn(entry, "object"));
    const extension = /\.([a-z0-9]+)$/i.exec(entry.name)?.[1].toLowerCase();
    check(passive.has(extension));
    return { dir: ["data/public", ...names.map(segment)].join("/") + "/", filename: segment(entry.name) };
  }

  async function objectRevision(root, entry, names, read) {
    const { dir, filename } = destination(entry, names);
    const path = dir + filename;
    check(digest(entry.sha512) && encoder.encode(path).length <= 2048);
    check(!Object.hasOwn(root.files, path) && !Object.hasOwn(root.files_optional || {}, path));
    const manifest = dir + "content.json";
    const rule = root.includes?.[manifest];
    check(rule?.optional_page === true && rule.includes_allowed === false && rule.files_allowed === "^$");
    check(digest(rule.page_sha512));
    const page = await read(manifest, rule.page_sha512);
    check(page?.address === root.address && page.inner_path === manifest);
    check(!Object.hasOwn(page.files || {}, filename));
    const info = declaration(page.files_optional?.[filename]);
    check(info.size === entry.size && info.sha512 === entry.sha512, changed);
    return info.sha512;
  }

  // The legacy format signs one declaration per MiB. Its revision follows
  // the ordered byte ranges, independent of any name, folder or object ID.
  function chunkRevision(root, entry) {
    const count = Math.ceil(entry.size / chunk);
    check(count <= 256);
    const prefix = "data/objects/" + (entry.object ?? entry.id) + "/";
    const parts = [];
    for (let index = 0; index < count; index++) {
      const info = optional(root, prefix + index + ".bin", chunk);
      check(info.size === Math.min(chunk, entry.size - index * chunk));
      parts.push([info.size, info.sha512]);
    }
    return hash.sha512(encoder.encode(JSON.stringify(parts)));
  }

  const extensions = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif", gif: "image/gif",
    mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", wav: "audio/wav", flac: "audio/flac", opus: "audio/ogg",
    mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", ogv: "video/ogg",
    pdf: "application/pdf", zip: "application/zip", txt: "text/plain", csv: "text/csv", md: "text/markdown"
  };

  function media(entry) {
    const fallback = "application/octet-stream";
    if (!entry.type || entry.type === fallback) {
      const ext = /\.([a-z0-9]+)$/i.exec(entry.name)?.[1].toLowerCase();
      return Object.hasOwn(extensions, ext) ? extensions[ext] : fallback;
    }
    const type = entry.type;
    if (typeof type !== "string" || !/^[a-z]{1,50}\/[a-z0-9.+_-]{1,100}$/.test(type)) return fallback;
    if (["text/html", "image/svg+xml", "application/xhtml+xml"].includes(type)) return fallback;
    return type;
  }

  const isSigner = value => valid(value) && value.length === 43;

  function checkFields(proof, fields) {
    check(Object.keys(proof).length === fields.length && fields.every(key => Object.hasOwn(proof, key)));
  }

  function checkCreator(proof) {
    check(record(proof) && (proof.v === 1 || proof.v === 2));
    if (proof.v === 2 && proof.kind === "wallet") {
      checkFields(proof, ["v", "kind", "account", "signature"]);
      const { account, signature } = proof;
      check(typeof account === "string" && /^0x[a-f0-9]{40}$/.test(account) && account !== "0x" + "0".repeat(40));
      check(typeof signature === "string" && /^0x[a-f0-9]{130}$/.test(signature));
      return;
    }
    const fields = ["v", "xid", "author", "signature"];
    if (proof.v === 2) {
      check(proof.kind === "xid");
      fields.push("kind");
    }
    checkFields(proof, fields);
    const { xid, author, signature } = proof;
    check(typeof xid === "string" && /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.epix$/.test(xid));
    check(isSigner(author) && typeof signature === "string" && /^[A-Za-z0-9+/]{87}=$/.test(signature));
    check(btoa(atob(signature)) === signature);
  }

  // Hash the stored media type before the viewer applies its fallback.
  function creatorSubject(source, entry) {
    const revision = hash.digest(JSON.stringify(["public", entry.sha512, entry.size, entry.name, entry.type || ""]));
    return { source, scope: "epix-lockr-file-v1", id: entry.id, revision };
  }

  function activeSigner(snapshot, xid, author) {
    check(record(snapshot) && !snapshot.error && snapshot.name === xid.slice(0, -5) && snapshot.tld === "epix");
    check(Array.isArray(snapshot.identities) && snapshot.identities.length <= 64);
    const keys = new Map();
    for (const identity of snapshot.identities) {
      check(isSigner(identity?.address) && !keys.has(identity.address));
      keys.set(identity.address, identity.active === true && identity.revoked_at === 0 && identity.revoked_at_time === 0);
    }
    return keys.get(author) === true;
  }

  async function verifyLegacyCreator(call, address, entry, signal) {
    const { xid, author, signature } = entry.creator;
    const payload = JSON.stringify(["Epix Lockr file creator", 1, address, entry.id, entry.sha512,
      entry.size, entry.name, entry.type || "", xid, author]);
    check(await call("ecdsaVerify", [payload, author, signature]) === true);
    signal?.throwIfAborted();
    const snapshot = await call("xidResolveName", [xid]);
    check(activeSigner(snapshot, xid, author));
  }

  // Only owner-pinned objects have a single signed file digest. Keep the
  // checked proof for review and never retry a failed v2 check as v1.
  async function creatorOf(call, address, entry, signal) {
    if (!Object.hasOwn(entry, "creator")) return null;
    try {
      check(entry.layout === 3 || entry.layout === 4);
      check(entry.type === undefined || (typeof entry.type === "string" && entry.type.length <= 160));
      const proof = entry.creator;
      checkCreator(proof);
      if (proof.v === 1) {
        await verifyLegacyCreator(call, address, entry, signal);
      } else {
        const subject = creatorSubject(address, entry);
        check(await call("creatorVerify", { subject, proof }) === true);
      }
      return Object.freeze(proof);
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  }

  async function inspect(call, href, signal) {
    const ref = parse(href);
    check(ref, "Choose a public Lockr file link without a password or extra parameters.");
    signal?.throwIfAborted();
    check(await call("corsPermission", [ref.address]) === "ok", "Access to the source Lockr was not granted.");
    signal?.throwIfAborted();
    const source = metadata(call, ref.address, signal);
    const raw = await source.root(true);
    const root = directory(raw, ref.address);
    const info = declaration(root.files[catalogPath], limit);
    const catalog = await source.read(catalogPath, info.sha512, info.size);
    check(catalog?.version === 1 && (!Object.hasOwn(catalog, "indexed") || typeof catalog.indexed === "boolean"));
    const folders = foldersOf(catalog);
    check(!folders.has(ref.itemId));
    const entry = catalog.indexed ? await indexed(catalog, folders, root, ref.itemId, source.read)
      : selected(catalog, ref.itemId, 100000);
    const names = ancestors(folders, entry.folder ?? null);
    const revision = Object.hasOwn(entry, "layout") ? await objectRevision(root, entry, names, source.read)
      : chunkRevision(root, entry);
    const creator = await creatorOf(call, ref.address, entry, signal);
    check(await source.root(false) === raw, changed);
    return { ...ref, name: entry.name, type: media(entry), size: entry.size, revision, creator };
  }

  return { parse, link, inspect };
})();

if (typeof module !== "undefined") module.exports = DiscoverSource;
