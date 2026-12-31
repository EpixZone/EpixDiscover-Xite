"use strict";

(() => {
  const el = id => document.getElementById(id);
  const frame = window.epixFrame;
  const manager = "epix18ketw9pqv0lyu9qfclfqf3qmsvge8d9655a8lkhzqxckc0hjvd2qfnkx2a";
  // Only the installed Lockr viewer can supply code. Listings supply data.
  const files = EpixFiles.create({ frame, pdfViewer: {
    address: manager,
    pins: {
      "pdf-viewer.js": "ca8406b1f03e211ecbb383b9c285a9b5870a843df9114d53092633344f7bdfbc",
      "vendor/pdf.js": "52d62fc5ae5700e65484b4d2aa43284617c8cfce4ff98aaa32362d2c054087e2",
      "vendor/pdf-worker.js": "28d71bd468b34dcba0c000b11bff61406697ad12148634090111a117faab9549"
    }
  } });
  const call = (cmd, params = {}) => frame.cmd(cmd, params);
  const directory = new Discover.Directory(call, DiscoverSource);
  const dialog = el("dialog");
  const kinds = { file: "File", pdf: "PDF", image: "Image", archive: "Archive", video: "Video", audio: "Audio" };
  const paths = {
    file: "M14 3H5v18h14V8z M14 3v6h5 M9 13h6 M9 17h4",
    pdf: "M14 3H5v18h14V8z M14 3v6h5 M8 14h8 M8 17h6",
    video: "M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2 M10 9l5 3-5 3z",
    image: "M3 3h18v18H3z M3 17l6-6 4 4 3-3 5 5 M15 8h.1",
    audio: "M9 17V6l11-3v12 M9 9l11-3 M9 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0 M20 15a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0",
    archive: "M3 4h18v5H3z M5 9v11h14V9 M10 13h4"
  };
  let state, loading, action, detach, timer, active = "latest", page = 1;
  let shownSource, writing = false, composing = false, pendingUpdate = false;

  function node(tag, text, className) {
    const part = document.createElement(tag);
    if (text) part.textContent = text;
    if (className) part.className = className;
    return part;
  }

  function group(className, ...children) {
    const box = node("div", "", className);
    box.append(...children);
    return box;
  }

  function button(text, click, className) {
    const control = node("button", text, className);
    control.type = "button";
    control.onclick = click;
    return control;
  }

  function field(text, input) {
    const label = node("label", text);
    label.append(input);
    return label;
  }

  function message(text = "", error = false) {
    const target = el(dialog.open ? "message" : "notice");
    target.classList.toggle("error", error);
    target.textContent = text;
  }

  function clearDialog() {
    action?.abort();
    action = null;
    shownSource = null;
    composing = false;
    detach?.();
    detach = null;
    for (const link of el("body").querySelectorAll("a")) link.removeAttribute("href");
    el("body").replaceChildren();
    el("message").textContent = "";
    dialog.close();
  }

  function show(heading, ...content) {
    clearDialog();
    el("heading").textContent = heading;
    el("body").append(...content);
    dialog.showModal();
  }

  async function task(label, operation) {
    if (action) return;
    const current = new AbortController();
    action = current;
    message(label);
    const buttons = el("body").querySelectorAll("button:not(:disabled)");
    buttons.forEach(btn => { btn.disabled = true; });
    try {
      await operation(current.signal);
    } catch (error) {
      if (!current.signal.aborted) message(error.message || error.error || "Could not complete this action.", true);
    } finally {
      buttons.forEach(btn => { btn.disabled = false; });
      if (action === current) action = null;
    }
  }

  function save(operation, confirmation) {
    return task("Waiting for EpixNet…", async signal => {
      writing = true;
      try {
        await operation(signal);
        signal.throwIfAborted();
        await refresh(confirmation);
      } catch (error) {
        if (!signal.aborted) await refresh(error.message || error.error || "Unable to confirm the change.", true);
      } finally {
        writing = false;
      }
    });
  }

  function size(bytes) {
    const power = Math.min(5, Math.floor(Math.log2(bytes) / 10));
    const unit = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"][power];
    return Number((bytes / 1024 ** power).toFixed(1)) + " " + unit;
  }

  function icon(kind) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", paths[kind]);
    svg.append(path);
    return group("type " + kind, svg);
  }

  function card(row) {
    const kind = Discover.kind(row.type);
    const meta = group("meta", icon(kind), node("span", kinds[kind] + " · " + size(row.size)));
    if (row.clock) meta.append(node("time", new Date(row.clock).toLocaleDateString()));
    const box = node("article");
    box.append(meta, node("h3", row.title));
    if (row.title !== row.name) box.append(node("small", row.name));
    if (row.description) box.append(node("p", row.description));
    return box;
  }

  function votes(count) {
    if (!count?.total) return "No votes yet";
    return count.remove + " to remove · " + (count.total - count.remove) + " to keep";
  }

  function result(row) {
    const box = card(row);
    const publisher = button(row.xid, () => {
      if (active === "mine") select("latest");
      el("publisher").value = row.xid;
      draw(1);
    }, "plain");
    box.append(group("source", "Listed by", publisher));
    const actions = group("buttons", button("Details", () => details(row)));
    if (state.moderation) {
      const tally = state.counts.get(row.key);
      const parent = state.counts.get(row.parent);
      if (parent?.remove >= 2) box.append(node("small", "Source reported by " + parent.remove + " xIDs", "flag"));
      const hint = node("small", tally?.own ? "Voted · " + Discover.reasons[tally.own] : votes(tally));
      if (tally?.remove >= 2) hint.className = "flag";
      actions.append(hint);
    }
    box.append(actions);
    return box;
  }

  function empty() {
    const fresh = state.rows.length === 0;
    const mine = active === "mine" && !state.user.name;
    const logo = Object.assign(node("img"), { src: "favicon.svg", alt: "" });
    if (mine) return group("empty", logo, node("h2", "Find your listings"),
      node("p", "Select the xID you used to publish in this directory."), button("Select xID", choose, "primary"));
    if (fresh) return group("empty", logo, node("h2", "Start this directory"),
      node("p", "Choose a public file in Lockr and review its listing. Your other files stay unlisted."),
      button("Publish the first file", publish, "primary"));
    return group("empty", logo, node("h2", "No matching files"), node("p", "Try another search or clear your filters."),
      button("Clear filters", () => { el("query").value = el("publisher").value = ""; select("latest"); }));
  }

  function draw(next = page) {
    if (!state) return;
    const filters = { mine: active === "mine", kind: kinds[active] ? active : "", text: el("query").value,
      publisher: el("publisher").value, page: next };
    const results = Discover.search(state, filters);
    page = results.page;
    el("total").textContent = results.total.toLocaleString() + (results.total === 1 ? " file" : " files");
    el("results").replaceChildren(...results.rows.map(result));
    if (!results.total) el("results").append(empty());
    el("pages").replaceChildren();
    if (results.pages <= 1) return;
    function flip(label, to) {
      return Object.assign(button(label, () => {
        draw(to);
        el("views").scrollIntoView({ block: "start" });
      }), { disabled: to < 1 || to > results.pages });
    }
    el("pages").append(flip("Previous", page - 1), node("small", "Page " + page + " of " + results.pages), flip("Next", page + 1));
  }

  function select(view) {
    active = view;
    for (const option of el("views").children) option.setAttribute("aria-pressed", String(option.dataset.view === view));
    el("publisher").disabled = active === "mine";
    if (active === "mine") el("publisher").value = "";
    draw(1);
  }

  function source(row) {
    return group("fields", node("small", "Source Lockr"), node("code", row.address), node("small", "File ID"), node("code", row.itemId));
  }

  function creatorInfo(creator) {
    if (!creator) return node("small", "No verified creator for this version.", "creator");
    const wallet = creator.kind === "wallet";
    const name = wallet ? creator.account : creator.xid;
    const signer = wallet ? "wallet" : "xID";
    return group("creator verified", node("strong", "Verified creator · " + name),
      node("small", "This " + signer + " signed this file version. A signature does not prove copyright ownership."));
  }

  function details(row) {
    const user = state.user;
    const tallies = [];
    const buttons = group("actions");
    if (row.xid === user.name) {
      buttons.append(button("Edit listing", () => publish(row)), button("Withdraw", () => withdraw(row)));
    }
    const note = node("p", "Opening checks the file details and any creator signature. EpixNet may ask for read access to this Lockr.", "note");
    if (state.moderation) {
      const file = state.counts.get(row.key);
      const parent = state.counts.get(row.parent);
      tallies.push(node("p", "File · " + votes(file)), node("p", "Source · " + votes(parent)));
      if (!file?.own) buttons.append(button("Vote on file", () => vote(row, "file")));
      if (!parent?.own) buttons.append(button("Vote on source", () => vote(row, "source")));
      if (file?.remove >= 2 || parent?.remove >= 2) note.classList.add("warning");
    }
    const viewer = group("file-view", note,
      button("Check and open", () => openFile(user, row, viewer), "primary"));
    show("File details", card(row), viewer, buttons, ...tallies,
      node("p", "Listed by " + row.xid + ". A listing does not prove authorship."), source(row));
    shownSource = row.address;
  }

  function openFile(user, row, viewer) {
    return task("Checking the public file…", async signal => {
      const { href, creator } = await directory.verify(user, row, signal);
      signal.throwIfAborted();
      const url = frame.localUrl(href);
      if (!url) throw new Error("Cannot determine your local EpixNet address.");
      const open = Object.assign(node("a", "Open in Lockr", "button primary"), { href: url, target: "_blank", rel: "noopener noreferrer" });
      // Only mount the verified reference. Titles and descriptions are untrusted
      // and must never create additional previews or request source grants.
      const preview = group("preview");
      if (Discover.kind(row.type) !== "file" && files.accepts(href)) {
        const link = Object.assign(node("a", row.name), { href, title: row.name });
        preview.append(link);
        files.mount(preview, { manualPictures: true });
        detach = () => files.closeIn(preview);
      }
      viewer.replaceChildren(creatorInfo(creator), node("small", "File details match. Only open files from sources you trust."),
        preview, open, node("small", "Share this link on any EpixNet node"), node("code", href));
      message("");
    });
  }

  function vote(row, scope) {
    const user = state.user;
    if (!user.name) return choose();
    const item = scope === "file";
    const select = node("select");
    select.append(new Option("Choose a vote", ""));
    for (const [key, text] of Object.entries(Discover.reasons)) {
      select.append(new Option(key === "keep" ? text : "Remove · " + text, key));
    }
    select.required = true;
    const form = node("form");
    form.append(field("Vote as " + user.name, select), Object.assign(node("button", "Submit vote", "primary"), { type: "submit" }));
    form.onsubmit = event => {
      event.preventDefault();
      return save(signal => directory.vote(user, row, scope, select.value, signal), "Vote signed. EpixNet will sync it with peers.");
    };
    const warning = item ? "This vote affects only this file in this directory." :
      "Removing this source hides every file from this Lockr in this directory.";
    show(item ? "Vote on file" : "Vote on source", item ? card(row) : node("code", row.address),
      node("strong", votes(state.counts.get(item ? row.key : row.parent))),
      node("p", warning, "note" + (item ? "" : " warning")),
      node("p", "Removal needs at least 10 verified xIDs and 75% of all votes, including votes to keep. Your xID and choice are public. Your vote is final."), form);
  }

  function withdraw(row) {
    const user = state.user;
    show("Withdraw this listing?", card(row),
      node("p", "This removes your listing here. The original file, other publishers’ listings and other directories stay unchanged."),
      button("Withdraw listing", () => save(signal => directory.withdraw(user, row, signal), "Listing withdrawn."), "primary"));
  }

  function publish(row) {
    if (!state.user.name) return choose();
    const user = state.user;
    if (row?.itemId) return checkFile(user, DiscoverSource.link(row.address, row.itemId));
    const link = Object.assign(node("textarea"), { placeholder: "epix://…/?file=…", rows: 2, maxLength: 2048, spellcheck: false });
    const next = button("Check file", () => checkFile(user, link.value.trim()), "primary");
    show("Publish a file", node("p", "Choose one public file from Lockr or paste its link. Only a link and listing details are shared."),
      field("Lockr file link", link), node("small", "Checking the signed details may request access to the source Lockr. Encrypted files cannot be listed."), next);
    composing = true;
    detach = files.installAttachments(el("body"), "textarea", {
      address: manager,
      onBusy: (_, busy) => { next.disabled = busy; },
      mount: (editor, bar) => editor.parentElement.after(bar)
    });
  }

  function checkFile(user, href) {
    return task("Checking the signed file details…", async signal => {
      const draft = await directory.prepare(user, href, signal);
      signal.throwIfAborted();
      edit(user, draft, draft);
    });
  }

  function edit(user, draft, data) {
    const title = Object.assign(node("input"), { value: data.title, maxLength: 120, required: true });
    const description = Object.assign(node("textarea"), { value: data.description, maxLength: 600, rows: 4 });
    const form = node("form");
    form.append(field("Title", title), field("Description", description),
      node("small", "Use plain text without links. These details and your xID will be public."),
      Object.assign(node("button", "Review listing", "primary"), { type: "submit" }));
    form.onsubmit = event => {
      event.preventDefault();
      try {
        review(user, draft, directory.metadata(draft, title.value, description.value));
      } catch (error) {
        message(error.message, true);
      }
    };
    show("Listing details", group("meta", icon(Discover.kind(draft.type)), draft.name, size(draft.size)),
      creatorInfo(draft.creator), form);
    composing = true;
  }

  function review(user, draft, value) {
    const submit = button("Publish listing", () => {
      if (writing) return;
      return save(signal => directory.publish(draft, value.title, value.description, signal),
        "Listing signed by " + user.name + ". EpixNet will sync it with peers.");
    }, "primary");
    show("Review listing", card(value), creatorInfo(draft.creator), source(draft),
      node("p", "Publish as " + user.name + " in this directory? This replaces any listing you already made here for this file."),
      node("code", user.address), group("actions", button("Edit", () => edit(user, draft, value)), submit));
    composing = true;
  }

  function manageVoting() {
    const snapshot = state;
    if (!snapshot?.canSetModeration) return;
    const enabled = !snapshot.moderation;
    const direction = enabled ? "on" : "off";
    const effect = enabled ? "Linked xIDs can vote on files and source Lockrs again." :
      "People won’t be able to vote on files or source Lockrs. Vote counts will be hidden.";
    show("Turn community voting " + direction + "?", node("code", snapshot.user.address),
      node("p", effect + " Previous removals stay blocked. People can still publish and withdraw listings."),
      node("p", "EpixNet will sign and publish this change for this directory using the owner key on this node.", "note"),
      button("Turn voting " + direction, () => save(signal => directory.setModeration(snapshot, enabled, signal),
        "Community voting is " + direction + ". Peers will see the change when they sync."), "primary"));
  }

  function about() {
    const rules = state.moderation ?
      "Each linked xID gets one vote per file and a separate vote per source. At least 10 xIDs must vote for removal and they must account for 75% of all votes." :
      "Community voting is off. People can still publish and withdraw listings. Previous removals stay blocked.";
    show("About this directory", node("code", state.user.address),
      node("p", "Each directory has its own public listings. Search uses metadata stored by your EpixNet node. File contents stay in the source Lockr."),
      node("p", rules),
      node("p", "Removal hides results here. Direct links, other directories and existing copies are unaffected. Peers may see different results until they sync."),
      button("Clone this directory", clone, "primary"));
  }

  function clone() {
    const address = state.user.address;
    show("Create your own directory", node("p", "EpixNet will create a separate Xite with its own address and signing key on this node."),
      node("p", "Your directory starts with voting on and keeps existing policy blocks. Listings and votes stay in their original directory.", "note"),
      button("Create directory", () => task("Waiting for EpixNet to create your directory…", async signal => {
        const result = await call("siteClone", { address, redirect: false });
        const next = result?.address;
        if (!next?.startsWith("epix1") || next === address || RemovalRegistry.normalizeAddress(next) !== next) {
          throw new Error("EpixNet did not confirm a new directory.");
        }
        const href = frame.localUrl("epix://" + next + "/");
        signal.throwIfAborted();
        if (!href) throw new Error("Cannot determine the local directory URL.");
        const open = Object.assign(node("a", "Open my directory", "button primary"), { href, target: "_top" });
        show("Directory created", node("code", next),
          node("p", "Keep a backup of your private node profile so you can sign future changes. Share only your public address."), open);
      }), "primary"));
  }

  async function choose() {
    clearDialog();
    try {
      await call("certXid");
      await refresh();
    } catch (error) {
      message(error.message || error.error || "No xID selected.", true);
    }
  }

  function reset() {
    loading?.abort();
    clearTimeout(timer);
    clearDialog();
    state = null;
    pendingUpdate = false;
    for (const id of ["publish", "account", "about", "clone"]) el(id).disabled = true;
    for (const id of ["results", "pages", "total"]) el(id).replaceChildren();
    el("voting").hidden = el("moderation").hidden = true;
    el("scope").textContent = "";
    el("account").textContent = "Select xID";
    el("account").classList.remove("linked");
    el("publisher").replaceChildren(new Option("All publishers", ""));
  }

  async function refresh(status = "", failed = false) {
    const previous = el("publisher").value;
    reset();
    el("refresh").disabled = false;
    message("Verifying the directory…");
    const request = new AbortController();
    loading = request;
    try {
      const next = await directory.read(request.signal);
      if (loading !== request) return;
      state = next;
      const publishers = new Set(state.rows.map(row => row.xid));
      for (const name of [...publishers].sort((a, b) => a.localeCompare(b))) {
        el("publisher").add(new Option(name, name));
      }
      if (publishers.has(previous)) el("publisher").value = previous;
      const title = state.user.label === "Epix Discover" ? "Directory" : state.user.label;
      el("scope").textContent = title + " · …" + state.user.address.slice(-10);
      el("scope").title = state.user.address;
      el("voting").textContent = state.moderation ? "Community voting on" : "Community voting off";
      el("voting").classList.toggle("off", !state.moderation);
      el("voting").hidden = false;
      el("moderation").hidden = !state.canSetModeration;
      el("account").textContent = state.user.name || "Select xID";
      el("account").classList.toggle("linked", !!state.user.name);
      for (const id of ["publish", "account", "about", "clone"]) el(id).disabled = false;
      draw();
      message(status, failed);
    } catch (error) {
      if (request.signal.aborted) return;
      reset();
      message(error.message || error.error || "Could not verify this directory. Refresh to try again.", true);
    }
  }

  function changed(cmd, event) {
    if (cmd !== "setSiteInfo") return;
    const { address, content, event: details } = event.params || {};
    const name = details?.[0];
    if (shownSource && address === shownSource && ["file_deleted", "site_changed"].includes(name)) {
      clearDialog();
      return;
    }
    if (state && address && state.user.address !== address) return;
    // Peers send "updated" on every sync check. Another owner tab can send
    // a plain siteInfo update. Re-read the verified index only on a change.
    const policy = content?.settings?.communityIndex;
    const votingChanged = (name === "updated" || !name) && state && address === state.user.address &&
      policy && (policy.moderation ?? true) !== state.moderation;
    const indexChanged = name === "community_index" || votingChanged;
    if (!indexChanged && !["site_changed", "cert_changed", "file_deleted"].includes(name)) return;
    // Preserve drafts and let a write finish publishing before it refreshes.
    if ((indexChanged && (composing || writing)) || (name === "site_changed" && writing)) {
      pendingUpdate = true;
      for (const id of ["results", "pages", "total", "publisher"]) el(id).replaceChildren();
      return;
    }
    reset();
    message("Updating the directory…");
    timer = setTimeout(() => refresh(), 250);
  }

  el("clone").onclick = clone;
  el("publish").onclick = () => publish();
  el("account").onclick = choose;
  el("query").oninput = el("publisher").onchange = () => draw(1);
  el("about").onclick = about;
  el("moderation").onclick = manageVoting;
  el("refresh").onclick = () => refresh();
  function dismiss() {
    if (pendingUpdate || writing) return refresh();
    clearDialog();
  }
  el("close").onclick = dismiss;
  dialog.oncancel = event => {
    event.preventDefault();
    return dismiss();
  };
  for (const option of el("views").children) option.onclick = () => select(option.dataset.view);
  frame.on("request", changed);
  frame.on("openWebsocket", () => refresh());
  frame.on("closeWebsocket", () => {
    reset();
    message("Disconnected. Waiting for EpixNet…", true);
    el("refresh").disabled = true;
  });
  addEventListener("pagehide", reset);
  addEventListener("pageshow", event => event.persisted && refresh());
  if (!frame.isEmbedded) message("Open this directory through EpixNet.", true);
})();
