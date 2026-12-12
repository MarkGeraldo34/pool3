(function () {
  "use strict";

  var C = window.VOUCHPOOL_CONFIG;
  var UG = 1000000; // ugnot per GNOT
  var app = document.getElementById("app");
  var state = { address: "", me: null, mode: "", balance: null, fresh: "" };
  var renderToken = 0;

  // ---------------------------------------------------------------- helpers

  // Builds DOM nodes. Text is always set with textContent, never as HTML,
  // because posts are written by strangers.
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.indexOf("on") === 0) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    });
    (kids || []).forEach(function (kid) {
      if (kid === null || kid === undefined || kid === false) return;
      el.appendChild(typeof kid === "string" ? document.createTextNode(kid) : kid);
    });
    return el;
  }

  function short(addr) {
    return addr && addr.length > 14 ? addr.slice(0, 7) + "…" + addr.slice(-5) : addr || "";
  }

  function gnot(ugnot) {
    return Number((ugnot / UG).toFixed(6)).toString() + " GNOT";
  }

  function plural(n, one, many) {
    return n + " " + (n === 1 ? one : many);
  }

  function ago(sec, now) {
    var d = Math.max(0, now - sec);
    if (d < 90) return "just now";
    if (d < 5400) return Math.round(d / 60) + " min ago";
    if (d < 129600) return Math.round(d / 3600) + " h ago";
    return Math.round(d / 86400) + " days ago";
  }

  function left(sec, now) {
    var d = sec - now;
    if (d <= 0) return "Expired";
    if (d < 5400) return "Expires in " + Math.max(1, Math.round(d / 60)) + " min";
    if (d < 129600) return "Expires in " + Math.round(d / 3600) + " h";
    return "Expires in " + Math.round(d / 86400) + " days";
  }

  function toast(msg, bad) {
    var box = document.getElementById("toasts");
    var t = h("div", { class: "toast" + (bad ? " bad" : ""), text: msg });
    box.appendChild(t);
    setTimeout(function () { t.remove(); }, bad ? 9000 : 4500);
  }

  function copy(text, okMsg) {
    var done = function () { toast(okMsg || "Copied."); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { toast("Copy failed. Select the text and copy it by hand.", true); });
    } else {
      toast("Copy is not available in this browser.", true);
    }
  }

  // ------------------------------------------------------------- chain reads

  async function read(path) {
    var res;
    try {
      res = await fetch(C.proxyPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "abci_query",
          params: { path: "vm/qrender", data: btoa(C.realm + ":" + path) }
        })
      });
    } catch (e) {
      throw new Error("Could not reach the site's chain reader.");
    }
    var json;
    try { json = await res.json(); } catch (e) { throw new Error("The chain reader sent back something unreadable."); }
    if (!res.ok || json.error) {
      throw new Error((json.error && (json.error.message || json.error.data)) || "The chain reader returned an error.");
    }
    var r = json.result && json.result.response;
    var base = r && (r.ResponseBase || r);
    if (!base) throw new Error("The chain reply had an unexpected shape.");
    if (base.Error) throw new Error("The realm did not answer. Check the realm path in config.js and that it is deployed.");
    var bytes = Uint8Array.from(atob(base.Data || ""), function (c) { return c.charCodeAt(0); });
    var text = new TextDecoder().decode(bytes);
    try { return JSON.parse(text); } catch (e) { throw new Error("The realm answered, but not with data this site understands. Redeploy the latest realm files."); }
  }

  // ----------------------------------------------------------------- wallet
  // Two ways to sign in:
  //  "adena": the Adena browser extension holds the key.
  //  "local": a key made in this page. Its 24-word phrase is kept in this
  //           browser's storage on this device, and the site signs for it.

  var KEY_STORE = "vp_phrase";
  var MODE_STORE = "vp_mode";
  var lib = null;       // the Gno client bundle, loaded only when needed
  var localWallet = null;

  function store(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function stored(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }

  function adenaReady() { return !!window.adena; }

  function loadLib() {
    if (window.GnoClient) { lib = window.GnoClient; return Promise.resolve(lib); }
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "gnoclient.js";
      s.onload = function () { lib = window.GnoClient; lib ? resolve(lib) : reject(new Error("The signing code did not start.")); };
      s.onerror = function () { reject(new Error("Could not load the signing code. Check your connection and try again.")); };
      document.head.appendChild(s);
    });
  }

  async function openLocal(phrase) {
    await loadLib();
    var w = await lib.GnoWallet.fromMnemonic(phrase);
    localWallet = w;
    providerReady = false;
    return w;
  }

  // The chain connection is made only when something needs it, so signing in
  // is instant and works before any network call.
  var providerReady = false;
  async function ensureProvider() {
    if (providerReady || !localWallet) return;
    localWallet.connect(await lib.GnoJSONRPCProvider.create(location.origin + C.proxyPath));
    providerReady = true;
  }

  async function createLocal() {
    await loadLib();
    var phrase = lib.newMnemonic();
    var w = await openLocal(phrase);
    store(KEY_STORE, phrase);
    store(MODE_STORE, "local");
    state.mode = "local";
    state.address = await w.getAddress();
    state.fresh = phrase; // shown once on the account page
    refreshMe().then(drawWallet);
  }

  async function restoreLocal(phrase) {
    phrase = String(phrase || "").trim().toLowerCase().replace(/\s+/g, " ");
    await loadLib();
    if (!lib.validMnemonic(phrase)) throw new Error("That is not a valid 24-word phrase. Check the spelling and the word order.");
    var w = await openLocal(phrase);
    store(KEY_STORE, phrase);
    store(MODE_STORE, "local");
    state.mode = "local";
    state.address = await w.getAddress();
    refreshMe().then(drawWallet);
  }

  async function connectAdena() {
    if (!adenaReady()) {
      toast("No Adena wallet found. Install the extension and reload, or create an account here instead.", true);
      return;
    }
    try {
      await window.adena.AddEstablish(C.appName);
      var acc = await window.adena.GetAccount();
      var addr = acc && ((acc.data && acc.data.address) || acc.address);
      if (!addr) throw new Error("The wallet did not return an address.");
      state.mode = "adena";
      state.address = addr;
      store(MODE_STORE, "adena");
      await refreshMe();
      toast("Wallet connected.");
    } catch (e) {
      toast("Could not connect the wallet: " + (e && e.message ? e.message : "request was declined."), true);
    }
    drawWallet();
    route();
  }

  function signOut() {
    state.address = ""; state.me = null; state.mode = ""; state.balance = null; localWallet = null; state.fresh = "";
    store(MODE_STORE, null);
    drawWallet();
    route();
  }

  function forgetKey() {
    store(KEY_STORE, null);
    signOut();
  }

  // On page load: pick up where this browser left off.
  async function resume() {
    var mode = stored(MODE_STORE);
    var phrase = stored(KEY_STORE);
    if (mode === "local" && phrase) {
      try {
        var w = await openLocal(phrase);
        state.mode = "local";
        state.address = await w.getAddress();
        refreshMe().then(drawWallet);
        refreshBalance();
      } catch (e) { /* stay signed out; the account page explains */ }
    }
  }

  async function refreshBalance() {
    if (state.mode !== "local" || !localWallet) { state.balance = null; return; }
    try { await ensureProvider(); state.balance = await localWallet.getBalance("ugnot"); } catch (e) { state.balance = null; }
    drawWallet();
  }

  async function refreshMe() {
    state.me = null;
    if (!state.address) return;
    try { state.me = await read("api/me/" + state.address); } catch (e) { state.me = null; }
  }

  function drawWallet() {
    var box = document.getElementById("wallet");
    box.textContent = "";
    if (!state.address) {
      box.appendChild(h("a", { class: "btn small", href: "#/account", text: "Sign in" }));
      return;
    }
    var bits = [];
    if (state.me) bits.push(plural(state.me.points, "point", "points"));
    if (state.balance !== null && state.balance !== undefined) bits.push(gnot(state.balance));
    box.appendChild(h("a", { class: "who", href: "#/account" }, [
      h("strong", { text: short(state.address) }),
      h("span", { class: "muted", text: bits.join(" · ") })
    ]));
  }

  function gnokeyCommand(func, args, sendUg) {
    var parts = ['gnokey maketx call', '-pkgpath "' + C.realm + '"', '-func "' + func + '"'];
    args.forEach(function (a) { parts.push('-args "' + String(a).replace(/"/g, '\\"') + '"'); });
    if (sendUg) parts.push('-send "' + sendUg + 'ugnot"');
    parts.push("-gas-fee " + C.gasFee + "ugnot", "-gas-wanted " + C.gasWanted,
      "-chainid " + C.chainId, '-remote "' + C.publicRpc + '"', "-broadcast", "YOUR_KEY_NAME");
    return parts.join(" \\\n  ");
  }

  async function callRealm(func, args, sendUg) {
    if (!state.address) throw new Error("Sign in first.");
    if (state.mode === "local") {
      if (!localWallet) throw new Error("Your key is not loaded. Open the Account page.");
      await ensureProvider();
      var funds = sendUg ? new Map([["ugnot", Number(sendUg)]]) : undefined;
      var res;
      try {
        res = await localWallet.callMethod(
          C.realm, func, args.map(String), lib.TransactionEndpoint.BROADCAST_TX_COMMIT,
          funds, undefined, { gas_wanted: BigInt(C.gasWanted), gas_fee: C.gasFee + "ugnot" }
        );
      } catch (e) {
        var m = String((e && e.message) || e);
        if (/insufficient|not exist|unknown address|account/i.test(m)) {
          throw new Error("This account has no GNOT yet. Open the Account page and get free testnet GNOT, then try again.");
        }
        throw new Error(m);
      }
      var bad = (res.check_tx && res.check_tx.ResponseBase && res.check_tx.ResponseBase.Error) ||
                (res.deliver_tx && res.deliver_tx.ResponseBase && res.deliver_tx.ResponseBase.Error);
      if (bad) {
        var log = (res.deliver_tx && res.deliver_tx.ResponseBase && res.deliver_tx.ResponseBase.Log) ||
                  (res.check_tx && res.check_tx.ResponseBase && res.check_tx.ResponseBase.Log) || "";
        throw new Error(cleanLog(log) || "The chain rejected the transaction.");
      }
      refreshBalance();
      return res;
    }
    if (!adenaReady()) throw new Error("No wallet found. Sign in on the Account page.");
    var message = {
      type: "/vm.m_call",
      value: {
        caller: state.address,
        send: sendUg ? sendUg + "ugnot" : "",
        pkg_path: C.realm,
        func: func,
        args: args.map(String)
      }
    };
    var out = await window.adena.DoContract({ messages: [message], gasFee: C.gasFee, gasWanted: C.gasWanted });
    if (out && out.status && out.status !== "success") {
      throw new Error(out.message || "The wallet reported that the transaction failed.");
    }
    return out;
  }

  // Realm panics come back wrapped in stack text. Keep the part a person can read.
  function cleanLog(log) {
    var m = /panic:\s*([^\n]+)/i.exec(log) || /Error:\s*([^\n]+)/i.exec(log);
    return (m ? m[1] : String(log).split("\n")[0]).slice(0, 240);
  }

  // One button that sends a transaction, plus a fallback that copies the gnokey command.
  function actionButtons(label, func, args, sendUg, onDone, opts) {
    opts = opts || {};
    var note = h("p", { class: "form-note", "aria-live": "polite" });
    var btn = h("button", { class: "btn" + (opts.cls ? " " + opts.cls : ""), type: "button", text: label });
    if (opts.disabledReason) { btn.disabled = true; note.textContent = opts.disabledReason; }
    btn.addEventListener("click", async function () {
      if (typeof args === "function") {
        var built = args();
        if (built.error) { note.className = "form-note bad"; note.textContent = built.error; return; }
        func = built.func || func; sendUg = built.send; var a = built.args; return go(a);
      }
      return go(args);
    });
    async function go(a) {
      btn.disabled = true;
      note.className = "form-note";
      note.textContent = (state.mode === "local" ? "Sending to the chain…" : "Waiting for your wallet to confirm…");
      try {
        await callRealm(func, a, sendUg);
        note.textContent = "";
        toast(opts.done || (label + ": done. It can take a few seconds to show up."));
        setTimeout(function () { refreshMe().then(drawWallet); onDone && onDone(); }, 2500);
      } catch (e) {
        note.className = "form-note bad";
        note.textContent = (e && e.message) || "That did not go through.";
        btn.disabled = false;
      }
    }
    var cmd = h("button", {
      class: "btn small ghost", type: "button", text: "Copy gnokey command",
      onclick: function () {
        var a = typeof args === "function" ? args() : { args: args, send: sendUg };
        if (a.error) { note.className = "form-note bad"; note.textContent = a.error; return; }
        copy(gnokeyCommand(a.func || func, a.args || args, a.send !== undefined ? a.send : sendUg), "gnokey command copied.");
      }
    });
    return h("div", { class: "action" }, [h("div", { class: "action-buttons" }, opts.noCmd ? [btn] : [btn, cmd]), note]);
  }

  // ------------------------------------------------------------ share links

  function postLink(id) { return location.origin + location.pathname + "#/post/" + id; }

  // Opens the post inside Telegram's Mini App when a bot link is configured.
  function telegramPostLink(id) {
    var base = (C.verifierUrl || "").replace(/\/+$/, "");
    return base ? base + "?startapp=post_" + id : "";
  }

  function sharePanel(post) {
    var web = postLink(post.id);
    var tg = telegramPostLink(post.id);
    var text = "Please look at this need on Blupool: " + post.title;
    var row = h("div", { class: "share-row" }, [
      h("button", { class: "btn small ghost", type: "button", text: "Copy link", onclick: function () { copy(web, "Link copied."); } })
    ]);
    row.appendChild(h("a", { class: "btn small ghost", target: "_blank", rel: "noopener noreferrer",
      href: "https://t.me/share/url?url=" + encodeURIComponent(tg || web) + "&text=" + encodeURIComponent(text), text: "Send on Telegram" }));
    return h("div", { class: "share" }, [row]);
  }

  var V3 = !!C.realmV3;

  // SHA-256 of a file, as 64 lowercase hex characters. It is computed in the browser,
  // so the document itself is never uploaded anywhere.
  async function sha256File(file) {
    if (!(window.crypto && crypto.subtle)) throw new Error("This browser cannot fingerprint files. Use a current browser over https.");
    var buf = await file.arrayBuffer();
    var digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.prototype.map.call(new Uint8Array(digest), function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  }
  var MAX_PROOF_FILE = 25 * 1024 * 1024;

  function openSheet(dlg) { if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", ""); }

  // A green check mark for money that has been released.
  function checkIcon() {
    var el = h("span", { class: "ok-check", "aria-hidden": "true" });
    el.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" focusable="false"><circle cx="10" cy="10" r="10" fill="currentColor"/><path d="M5.6 10.4l3 3 5.8-6.4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    return el;
  }

  // ----------------------------------------------------------------- ladder

  // Each deposit is a rung, ordered by the vouch count that releases it.
  // The marker shows where the post stands now.
  function ladder(deposits, vouches, now, opts) {
    opts = opts || {};
    var rungs = deposits.slice().sort(function (a, b) { return a.threshold - b.threshold || a.id - b.id; });
    var ol = h("ol", { class: "ladder" });
    var placed = false;

    function marker() {
      return h("li", { class: "marker" }, [
        h("div", { class: "marker-dot", "aria-hidden": "true" }),
        h("div", { class: "marker-tag", text: plural(vouches, "vouch", "vouches") + " so far" })
      ]);
    }

    rungs.forEach(function (d) {
      if (!placed && d.threshold > vouches) { ol.appendChild(marker()); placed = true; }
      var st = d.status;
      if (st === "active" && now > d.expires) st = "expired";
      var line;
      if (st === "released") line = "Released to the author.";
      else if (st === "reclaimed") line = "Returned to the donor.";
      else if (st === "expired") line = "Not released in time. The donor can take it back.";
      else if (opts.frozen && st === "active") line = "This post is frozen. The donor can take it back now.";
      else line = "Waiting for " + plural(d.threshold - vouches, "more vouch", "more vouches") + "." + (opts.noExpiry ? "" : " " + left(d.expires, now) + ".");

      var kids = [
        h("div", { class: "rung-amount", text: gnot(d.amount) }),
        h("div", { class: "rung-meta", text: "From " + short(d.donor) + ". Released at " + plural(d.threshold, "vouch", "vouches") + "." }),
        h("div", { class: "rung-state" }, st === "released" ? [checkIcon(), line] : [line])
      ];
      if (opts.canReclaim && opts.canReclaim(d) && (st === "expired" || (opts.frozen && st === "active"))) {
        kids.push(actionButtons("Reclaim " + gnot(d.amount), "Reclaim", [opts.postId, d.id], 0, opts.onDone));
      }
      ol.appendChild(h("li", { class: "rung", "data-state": st, "data-id": d.id }, [
        h("div", { class: "rung-num", text: String(d.threshold), "aria-hidden": "true" }),
        h("div", {}, kids)
      ]));
    });
    if (!placed) ol.appendChild(marker());
    return ol;
  }

  // ------------------------------------------------------------------ views

  function errorBlock(message, retry) {
    return h("div", { class: "error-block", role: "alert" }, [
      h("p", { text: message }),
      h("button", { class: "btn small", type: "button", onclick: retry, text: "Try again" })
    ]);
  }

  function heroDemo() {
    // One deposit at a time. When the first is released, a second can follow. After two, the post closes.
    var first = { id: 0, donor: "g1ama…demo1", amount: 3 * UG, threshold: 3 };
    var second = { id: 1, donor: "g1tun…demo2", amount: 1 * UG, threshold: 5 };
    var count = 2;
    var box = h("div", { class: "demo" });
    var prev = {};

    function draw() {
      var deps = [first].concat(count >= first.threshold ? [second] : []).map(function (s) {
        return { id: s.id, donor: s.donor, amount: s.amount, threshold: s.threshold,
          status: s.threshold <= count ? "released" : "active", expires: 4102444800 };
      });
      box.textContent = "";
      box.appendChild(h("h2", { text: "How a post fills up" }));
      box.appendChild(h("p", { class: "demo-note", text: "Example only. One donor at a time picks how many vouches must happen before their money moves." }));
      var l = ladder(deps, count, 0, { noExpiry: true });
      Array.prototype.forEach.call(l.querySelectorAll(".rung"), function (li) {
        var id = li.getAttribute("data-id");
        var now = li.getAttribute("data-state");
        if (prev[id] === "active" && now === "released") li.classList.add("pop");
        prev[id] = now;
      });
      box.appendChild(l);
      var done = count >= second.threshold;
      var line = done ? "Both deposits released. The post closes." : count >= first.threshold ? "First deposit released. One more can follow." : "One deposit is waiting.";
      box.appendChild(h("p", { class: "demo-status", text: line }));
      box.appendChild(h("button", {
        class: "btn small", type: "button", text: done ? "Start the example again" : "Add a vouch",
        onclick: function () { count = done ? 2 : count + 1; if (done) prev = {}; draw(); }
      }));
    }
    prev[first.id] = first.threshold <= count ? "released" : "active";
    draw();
    return box;
  }

  async function viewHome(token) {
    var wrap = h("div", {}, [
      h("section", { class: "hero" }, [
        h("div", { class: "hero-in" }, [
          h("div", {}, [
            h("h1", { text: "Help lands when people vouch." }),
            h("p", { class: "lead", text: "Someone posts a need with proof. Donors lock funds and choose how many community vouches must happen before the money is released to that person." }),
            h("div", { class: "hero-actions" }, [
              h("a", { class: "btn ochre", href: "#/new", text: "Post a need" }),
              h("a", { class: "btn ghost", href: "#/verify", text: "Become a voucher" })
            ])
          ]),
          heroDemo()
        ])
      ]),
      h("div", { class: "wrap" }, [
        h("ol", { class: "steps" }, [
          h("li", {}, [h("span", { class: "n", text: "1" }), h("b", { text: "Post a need with proof" }), h("span", { text: "A bill, a letter, a report. Everyone can read it." })]),
          h("li", {}, [h("span", { class: "n", text: "2" }), h("b", { text: "A donor locks money" }), h("span", { text: "One donor at a time picks how many vouches must happen before their money moves." })]),
          h("li", {}, [h("span", { class: "n", text: "3" }), h("b", { text: "Vouchers confirm" }), h("span", { text: "Verified members vouch. At the donor's number the money is released and the next donor can step in. After two deposits the post closes." })])
        ]),
        h("section", { class: "section", "aria-labelledby": "open-h" }, [
          h("div", { class: "feed-head" }, [h("h2", { id: "open-h", text: "Open needs" }), h("p", { id: "feed-stats", class: "muted" })]),
          h("div", { id: "feed-slot", class: "muted", text: "Reading the chain…" })
        ])
      ])
    ]);
    app.textContent = "";
    app.appendChild(wrap);

    var slot = document.getElementById("feed-slot");
    try {
      var data = await read("api/posts");
      if (token !== renderToken) return;
      slot.className = "";
      slot.textContent = "";
      document.getElementById("feed-stats").textContent = plural(data.total, "post", "posts") + " · " + plural(data.eligible, "verified voucher", "verified vouchers");
      if (!data.posts.length) {
        slot.appendChild(h("div", { class: "empty" }, [
          h("p", { text: "No needs have been posted yet. Yours can be the first." }),
          h("a", { class: "btn", href: "#/new", text: "Post the first need" })
        ]));
        return;
      }
      var filter = "all", query = "";
      var list = h("div", {});
      var search = h("input", { id: "q", type: "search", placeholder: "Search by title, address or post number", autocomplete: "off", "aria-label": "Search needs" });
      var chips = [
        ["all", "All"],
        ["vouch", "Need vouches"],
        ["fund", "Open for deposits"],
        ["closed", "Closed"]
      ];
      var chipRow = h("div", { class: "chips", role: "group", "aria-label": "Filter needs" });
      function matches(p) {
        if (filter === "vouch" && !(!p.closed && p.live > 0)) return false;
        if (filter === "fund" && !(p.canFund !== false && !p.closed)) return false;
        if (filter === "closed" && !p.closed) return false;
        if (!query) return true;
        var q = query.toLowerCase();
        if (q.charAt(0) === "#") return String(p.id) === q.slice(1);
        return String(p.id) === q || p.title.toLowerCase().indexOf(q) !== -1 || p.author.toLowerCase().indexOf(q) !== -1;
      }
      function drawList() {
        list.textContent = "";
        var shown = data.posts.filter(matches);
        if (!shown.length) {
          list.appendChild(h("div", { class: "empty" }, [h("p", { text: "No needs match. Clear the search or pick another filter." })]));
          return;
        }
        var ul = h("ul", { class: "feed" });
        shown.forEach(function (p) {
          ul.appendChild(h("li", {}, [
            h("a", { class: "need", href: "#/post/" + p.id }, [
              h("span", { class: "need-title", text: p.title }),
              h("span", { class: "need-count" }, [h("strong", { text: String(p.vouches) }), h("span", { text: p.vouches === 1 ? "vouch" : "vouches" })]),
              h("span", { class: "need-meta" }, [
                h("span", { class: "chip", text: "#" + p.id }),
                short(p.author) + ", " + ago(p.created, data.now),
                p.closed ? h("span", { class: "chip", text: "Closed" })
                  : p.frozen ? h("span", { class: "chip warn", text: "Frozen" })
                  : p.live > 0 ? h("span", { class: "chip open", text: "Deposit waiting" })
                  : h("span", { class: "chip open", text: "Open for a deposit" }),
                p.released > 0 ? h("span", { class: "chip", text: p.released + " of 2 funded" }) : null
              ])
            ])
          ]));
        });
        list.appendChild(ul);
      }
      function drawChips() {
        chipRow.textContent = "";
        chips.forEach(function (c) {
          chipRow.appendChild(h("button", { class: "filter", type: "button", text: c[1], "aria-pressed": filter === c[0] ? "true" : "false",
            onclick: function () { filter = c[0]; drawChips(); drawList(); } }));
        });
      }
      search.addEventListener("input", function () { query = search.value.trim(); drawList(); });
      drawChips();
      slot.appendChild(h("div", { class: "finder" }, [search, chipRow]));
      slot.appendChild(list);
      drawList();
    } catch (e) {
      if (token !== renderToken) return;
      slot.className = "";
      slot.textContent = "";
      slot.appendChild(errorBlock(e.message, route));
    }
  }

  // A receipt-style strip for deposits that were released. Two pips show how many of the 2 slots are used.
  function priorNote(p, released, live, now) {
    if (!released.length) return null;
    var rows = released.map(function (d) {
      return h("li", { class: "funded-row" }, [
        checkIcon(),
        h("div", {}, [
          h("div", { class: "funded-amount", text: gnot(d.amount) + " released" }),
          h("div", { class: "funded-meta", text: "From " + short(d.donor) + ", at " + plural(d.threshold, "vouch", "vouches") })
        ])
      ]);
    });
    var pips = h("span", { class: "pips", role: "img", "aria-label": released.length + " of 2 deposits released" }, [
      h("i", { class: "pip on" }), h("i", { class: "pip" + (released.length >= 2 ? " on" : "") })
    ]);
    var next = p.closed ? "Both deposits are in. This post is closed."
      : live.length ? "A second deposit is waiting for vouches."
      : "One more deposit can still be made.";
    return h("div", { class: "funded", role: "note" }, [
      h("div", { class: "funded-head" }, [h("strong", { text: released.length >= 2 ? "Fully funded" : "Funded once already" }), pips]),
      h("ul", { class: "funded-list" }, rows),
      h("p", { class: "funded-next", text: next })
    ]);
  }

  // What the chain already knows about this author: their other needs and how they ended.
  // It is context for the reader, not a trust score or proof that this post is real.
  async function loadAuthorHistory(p, box) {
    try {
      var feed = await read("api/posts");
      var mine = (feed.posts || []).filter(function (x) { return x.author === p.author; });
      var others = mine.filter(function (x) { return x.id !== p.id; });
      box.textContent = "";
      box.appendChild(h("strong", { text: "About this author" }));
      if (!others.length) {
        box.appendChild(h("p", { text: "This is the first need this author has posted." }));
      } else {
        var shown = others.slice(0, 6);
        var details = await Promise.all(shown.map(function (o) {
          return read("api/post/" + o.id).then(function (r) { return r.post; }).catch(function () { return null; });
        }));
        var releasedCount = 0, releasedUg = 0;
        details.forEach(function (d) {
          if (!d) return;
          d.deposits.forEach(function (x) { if (x.status === "released") { releasedCount++; releasedUg += x.amount; } });
        });
        var closed = others.filter(function (x) { return x.closed; }).length;
        var first = Math.min.apply(null, mine.map(function (x) { return x.created; }));
        var parts = [plural(others.length, "earlier need", "earlier needs") + ", " + closed + " closed."];
        if (details.every(Boolean)) {
          parts.push(releasedCount ? plural(releasedCount, "deposit", "deposits") + " released to this author, " + gnot(releasedUg) + " in total." : "No deposits released to this author yet.");
        }
        parts.push("First posted " + ago(first, feed.now) + ".");
        box.appendChild(h("p", { text: parts.join(" ") }));
        var ul = h("ul", { class: "history-list" });
        shown.forEach(function (o, i) {
          var d = details[i];
          var rel = d ? d.deposits.filter(function (x) { return x.status === "released"; }).length : null;
          ul.appendChild(h("li", {}, [
            h("a", { href: "#/post/" + o.id, text: "#" + o.id + " " + o.title }),
            h("span", { class: "muted", text: " " + (o.closed ? "Closed" : "Open") + (rel === null ? "" : ", " + plural(rel, "deposit", "deposits") + " released") })
          ]));
        });
        box.appendChild(ul);
        if (others.length > shown.length) box.appendChild(h("p", { class: "hint", text: "Showing the latest " + shown.length + " of " + others.length + "." }));
      }
      box.appendChild(h("p", { class: "hint", text: "A clean history is not proof. Check this post's proof yourself." }));
    } catch (e) {
      box.remove();
    }
  }

  // The proof fingerprint: the SHA-256 the author committed to when posting.
  // A voucher can drop the document they were shown here to compare it.
  function proofSeal(p, isAuthor) {
    var out = h("div", { class: "seal" });
    out.appendChild(h("div", { class: "seal-head" }, [
      h("strong", { text: "Proof fingerprint" }),
      h("span", { class: "chip" + (p.locked ? " ok" : ""), text: p.locked ? "Locked" : "Link still editable" })
    ]));
    out.appendChild(h("code", { class: "seal-hash", text: p.proofHash }));
    out.appendChild(h("p", { class: "hint", text: p.locked
      ? "The author committed to this fingerprint when posting. The proof link can no longer be changed, because the post has a vouch or a deposit."
      : "The author committed to this fingerprint when posting. The link can be edited until the first vouch or deposit. The fingerprint never changes." }));
    var result = h("p", { class: "seal-result", "aria-live": "polite" });
    var pick = h("input", { id: "seal-file", type: "file" });
    pick.addEventListener("change", async function () {
      var f = pick.files && pick.files[0];
      result.className = "seal-result";
      result.textContent = "";
      if (!f) return;
      if (f.size > MAX_PROOF_FILE) { result.className = "seal-result bad"; result.textContent = "That file is over 25 MB."; return; }
      result.textContent = "Checking…";
      try {
        var got = await sha256File(f);
        if (got === p.proofHash) {
          result.className = "seal-result ok";
          result.textContent = "";
          result.appendChild(checkIcon());
          result.appendChild(document.createTextNode(" This file matches the author's fingerprint."));
        } else {
          result.className = "seal-result bad";
          result.textContent = "This file does not match the fingerprint. It is not the document the author committed to.";
        }
      } catch (e) { result.className = "seal-result bad"; result.textContent = (e && e.message) || "Could not read that file."; }
    });
    out.appendChild(h("div", { class: "seal-check" }, [
      h("label", { for: "seal-file", text: "Check a document you were shown" }), pick, result
    ]));
    if (isAuthor && !p.locked && !p.closed) out.appendChild(editProofButton(p));
    return out;
  }

  function editProofButton(p) {
    var link = h("input", { id: "proof-link", type: "text", maxlength: "500", autocomplete: "off", value: p.proof });
    var dlg = h("dialog", { class: "sheet", "aria-labelledby": "ep-h" }, [
      h("h2", { id: "ep-h", text: "Edit proof link" }),
      h("p", { text: "You can change the link until the first vouch or deposit. After that it is locked. The fingerprint stays the same." }),
      h("div", { class: "field" }, [h("label", { for: "proof-link", text: "Proof link" }), link]),
      actionButtons("Save link", "UpdateProof", function () {
        var v = link.value.trim();
        if (!v) return { error: "Add a proof link." };
        return { func: "UpdateProof", args: [p.id, v], send: 0 };
      }, 0, function () { if (dlg.close) dlg.close(); route(); }, { noCmd: true, done: "Proof link updated." }),
      h("button", { class: "btn small ghost", type: "button", text: "Cancel", onclick: function () { dlg.close(); } })
    ]);
    dlg.addEventListener("click", function (e) { if (e.target === dlg) dlg.close(); });
    return h("div", { class: "seal-edit" }, [
      h("button", { class: "btn small ghost", type: "button", text: "Edit proof link", onclick: function () { openSheet(dlg); } }), dlg
    ]);
  }

  // Report button. Two reports freeze the post.
  function reportBar(p, why) {
    var dlg = h("dialog", { class: "sheet", "aria-labelledby": "rp-h" }, [
      h("h2", { id: "rp-h", text: "Report this post" }),
      h("p", { text: "Report it if the proof looks false, does not match the post, or the story seems made up." }),
      h("p", { text: plural(p.flagsNeeded || 2, "report", "reports") + " freeze a post. Nothing on it is released, and donors can take their deposits back." }),
      h("p", { class: "hint", text: "You can report a post once, and a report cannot be taken back." }),
      actionButtons("Report post", "Flag", [p.id], 0, function () { if (dlg.close) dlg.close(); route(); }, { noCmd: true, cls: "danger", done: "Report sent. It can take a few seconds to show up." }),
      h("button", { class: "btn small ghost", type: "button", text: "Cancel", onclick: function () { dlg.close(); } })
    ]);
    dlg.addEventListener("click", function (e) { if (e.target === dlg) dlg.close(); });
    var btn = h("button", { class: "btn small ghost report-btn", type: "button", onclick: function () { openSheet(dlg); } }, [
      h("span", { class: "flag-ico", "aria-hidden": "true" }), "Report"
    ]);
    if (why) btn.disabled = true;
    var kids = [btn];
    var status = p.flags > 0 ? plural(p.flags, "report", "reports") + " of " + (p.flagsNeeded || 2) + " needed to freeze this post." : "";
    if (status) kids.push(h("span", { class: "report-count", text: status }));
    var wrap = h("div", { class: "report-row" }, kids);
    var box = h("div", {}, [wrap, why ? h("p", { class: "hint report-why", text: why }) : null, dlg]);
    return box;
  }

  async function viewPost(id, token) {
    app.textContent = "";
    var page = h("div", { class: "page wide" }, [h("p", { class: "muted", text: "Reading the chain…" })]);
    app.appendChild(page);
    var data;
    try {
      data = await read("api/post/" + id);
      if (data.error || !data.post) throw new Error("That post does not exist.");
    } catch (e) {
      if (token !== renderToken) return;
      page.textContent = "";
      page.appendChild(h("a", { class: "back", href: "#/", text: "Back to open needs" }));
      page.appendChild(errorBlock(e.message, route));
      return;
    }
    if (token !== renderToken) return;
    var p = data.post, now = data.now;
    var me = state.address;
    var isAuthor = me && me === p.author;
    var eligible = !!(state.me && state.me.eligible);
    var already = me && p.vouchers.indexOf(me) !== -1;
    var live = p.deposits.filter(function (d) { return d.status === "active" && now <= d.expires; });
    var active = p.deposits.filter(function (d) { return d.status === "active"; });
    var released = p.deposits.filter(function (d) { return d.status === "released"; });

    page.textContent = "";
    var col = h("div", { class: "post-main" });
    var side = h("div", { class: "post-side" });
    page.appendChild(h("a", { class: "back", href: "#/", text: "Back to open needs" }));
    page.appendChild(h("div", { class: "post-grid" }, [col, side]));
    col.appendChild(h("p", { class: "post-id" }, [h("span", { class: "chip", text: "Post #" + p.id })]));
    var prior = priorNote(p, released, live, now);
    col.appendChild(h("h1", { class: "post-title", text: p.title }));
    col.appendChild(h("p", { class: "byline", text: "Posted by " + short(p.author) + ", " + ago(p.created, now) + (p.closed ? ". Closed." : "") }));
    if (p.frozen) {
      col.appendChild(h("div", { class: "frozen", role: "alert" }, [
        h("strong", { text: "Frozen after " + plural(p.flags, "report", "reports") }),
        h("p", { text: "Nothing on this post will be released. Donors can take their deposits back now." })
      ]));
    }
    if (prior) col.appendChild(prior);
    col.appendChild(h("p", { class: "post-body", text: p.body }));

    var proof = h("div", { class: "proof" }, [h("strong", { text: "Proof: " })]);
    if (/^https?:\/\//i.test(p.proof)) {
      proof.appendChild(h("a", { href: p.proof, target: "_blank", rel: "noopener noreferrer", text: p.proof }));
    } else {
      proof.appendChild(document.createTextNode(p.proof));
    }
    col.appendChild(proof);
    col.appendChild(h("p", { class: "hint", text: "The chain cannot check proof. Open it, judge it, and only then vouch or give." }));
    if (V3 && p.proofHash) col.appendChild(proofSeal(p, isAuthor));
    var history = h("div", { class: "history", "aria-live": "polite" }, [h("p", { class: "muted", text: "Checking this author's history…" })]);
    col.appendChild(history);
    loadAuthorHistory(p, history);
    col.appendChild(sharePanel(p));
    if (V3 && p.flags !== undefined && !p.closed && !p.frozen) {
      var isDonorHere = p.deposits.some(function (d) { return d.donor === me && d.status !== "reclaimed"; });
      var reportWhy = !me ? "Sign in to report."
        : isAuthor ? "You cannot report your own post."
        : (p.flaggers || []).indexOf(me) !== -1 ? "You have already reported this post."
        : (!eligible && !isDonorHere) ? "Only donors on this post and verified vouchers can report it."
        : "";
      col.appendChild(reportBar(p, reportWhy));
    }

    // One button each for vouching, depositing and closing. Deposit opens a small form.
    var acts = h("div", { class: "post-actions" });
    side.appendChild(acts);

    var reason = "";
    if (p.closed) reason = "This post is closed.";
    else if (p.frozen) reason = "This post is frozen after reports.";
    else if (!me) reason = "Sign in to vouch.";
    else if (isAuthor) reason = "You cannot vouch for your own post.";
    else if (!eligible) reason = "This account is not verified as a voucher yet.";
    else if (already) reason = "You have already vouched for this post.";
    if (!p.closed) {
      acts.appendChild(h("details", { class: "checks" }, [
        h("summary", { text: "How to check this proof" }),
        h("ul", {}, [
          h("li", { text: "Open the proof and read it yourself. Do not rely on the headline." }),
          h("li", { text: "Does it name the same person or situation as the post?" }),
          h("li", { text: "Does the amount on the bill, quote or letter match what is asked?" }),
          h("li", { text: "Is it dated recently and from a real source, such as a clinic, school or shop?" }),
          h("li", { text: "Can you check another way, such as a call or a question to the author?" }),
          h("li", { text: "Vouch only if you would tell a friend it is real. A vouch cannot be taken back." })
        ])
      ]));
    }
    var vouchAct = actionButtons("Vouch", "Vouch", [p.id], 0, route, { disabledReason: reason, noCmd: true, cls: "wide", done: "Vouch sent. It can take a few seconds to show up." });
    if (!reason) {
      var vbtn = vouchAct.querySelector(".btn");
      var sure = h("input", { id: "sure", type: "checkbox" });
      vbtn.disabled = true;
      sure.addEventListener("change", function () { vbtn.disabled = !sure.checked; });
      acts.appendChild(h("label", { class: "sure", for: "sure" }, [sure, h("span", { text: "I opened the proof and checked it against this post." })]));
    }
    acts.appendChild(vouchAct);
    if (me && !eligible && !isAuthor && !p.closed) acts.appendChild(h("p", { class: "hint" }, [h("a", { href: "#/verify", text: "See how to become a voucher" })]));

    var giveReason = p.closed ? "This post is closed."
      : p.frozen ? "This post is frozen after reports."
      : released.length >= 2 ? "This post has received its 2 deposits."
      : isAuthor ? "You cannot fund your own post."
      : live.length > 0 ? "A deposit is already waiting on this post. Once it is released or expires, the next donor can fund it."
      : !me ? "Sign in to deposit." : "";
    var amt = h("input", { id: "amt", type: "number", min: "1", step: "0.1", value: "1", inputmode: "decimal" });
    var thr = h("input", { id: "thr", type: "number", min: String(p.vouches + 1), max: "100", step: "1", value: String(Math.max(p.vouches + 1, 3)), inputmode: "numeric" });
    var dlg = h("dialog", { class: "sheet", "aria-labelledby": "give-h" });
    dlg.appendChild(h("h2", { id: "give-h", text: "Make a deposit" }));
    dlg.appendChild(h("p", { text: "Your money is locked here. It goes to the author when the post reaches your vouch count within 7 days. If it does not, you can take it back." }));
    dlg.appendChild(h("p", { class: "hint", text: "Open and read the proof before you deposit. The chain cannot check it for you." }));
    dlg.appendChild(h("div", { class: "split" }, [
      h("div", { class: "field" }, [h("label", { for: "amt", text: "Amount in GNOT" }), amt, h("p", { class: "hint", text: "At least 1 GNOT. You earn 1 point per whole GNOT once it is released." })]),
      h("div", { class: "field" }, [h("label", { for: "thr", text: "Release at this many vouches" }), thr,
        h("p", { class: "hint", text: "Must be above the current " + plural(p.vouches, "vouch", "vouches") + "." })])
    ]));
    dlg.appendChild(actionButtons("Lock funds", "Deposit", function () {
      var a = Number(amt.value), t = parseInt(thr.value, 10);
      var ug = Math.round(a * UG);
      if (!isFinite(a) || ug < UG) return { error: "Enter at least 1 GNOT." };
      if (!(t > p.vouches)) return { error: "Pick a vouch count above " + p.vouches + "." };
      if (t > 100) return { error: "The highest vouch count allowed is 100." };
      return { func: "Deposit", args: [p.id, t], send: ug };
    }, 0, function () { if (dlg.close) dlg.close(); route(); }, { done: "Deposit sent. It can take a few seconds to show up." }));
    dlg.appendChild(h("button", { class: "btn small ghost", type: "button", text: "Cancel", onclick: function () { dlg.close(); } }));
    dlg.addEventListener("click", function (e) { if (e.target === dlg) dlg.close(); });
    page.appendChild(dlg);

    var depBtn = h("button", { class: "btn ochre wide", type: "button", text: "Deposit", onclick: function () {
      if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", "");
    } });
    if (giveReason) depBtn.disabled = true;
    acts.appendChild(h("div", { class: "action" }, [h("div", { class: "action-buttons" }, [depBtn]), giveReason ? h("p", { class: "form-note", text: giveReason }) : null]));

    if (isAuthor && !p.closed) {
      acts.appendChild(actionButtons("Close post", "ClosePost", [p.id], 0, route, {
        disabledReason: active.length ? "You can close once every deposit has been released or taken back." : "",
        noCmd: true, cls: "wide ghost", done: "Post closed."
      }));
    }

    // Deposits
    var depPanel = h("section", { class: "panel", "aria-labelledby": "dep-h" }, [h("h2", { id: "dep-h", text: "Deposits" })]);
    if (!p.deposits.length) {
      depPanel.appendChild(h("p", { class: "muted", text: "No one has put money on this need yet." }));
      depPanel.appendChild(ladder([], p.vouches, now));
    } else {
      depPanel.appendChild(ladder(p.deposits, p.vouches, now, {
        postId: p.id,
        frozen: !!p.frozen,
        canReclaim: function (d) { return me && me === d.donor; },
        onDone: route
      }));
    }
    side.appendChild(depPanel);
  }

  function viewNew() {
    app.textContent = "";
    var title = h("input", { id: "t", type: "text", maxlength: "120", autocomplete: "off" });
    var body = h("textarea", { id: "b", maxlength: "2000" });
    var proof = h("input", { id: "p", type: "text", maxlength: "500", autocomplete: "off", placeholder: "https://…" });
    var reason = !state.address ? "Sign in to post." : "";
    var docHash = "";
    var docNote = h("p", { class: "hint", "aria-live": "polite", text: "Attach the bill, letter or photo. It stays on your device: only its fingerprint (SHA-256) is saved on the chain, so nobody can swap the document later." });
    var docFile = h("input", { id: "pd", type: "file" });
    docFile.addEventListener("change", async function () {
      docHash = "";
      var f = docFile.files && docFile.files[0];
      if (!f) return;
      if (f.size > MAX_PROOF_FILE) { docNote.className = "hint bad"; docNote.textContent = "That file is over 25 MB."; return; }
      docNote.className = "hint"; docNote.textContent = "Working out the fingerprint…";
      try { docHash = await sha256File(f); docNote.textContent = "Fingerprint ready: " + docHash.slice(0, 12) + "…" + docHash.slice(-6) + ". Keep this file: vouchers may ask to see it."; }
      catch (e) { docNote.className = "hint bad"; docNote.textContent = (e && e.message) || "Could not read that file."; }
    });
    app.appendChild(h("div", { class: "page" }, [
      h("h1", { text: "Post a need" }),
      h("p", { class: "lead", text: "Say what you need, why, and show proof. Donors and vouchers will read this before they act." }),
      h("div", { class: "field" }, [h("label", { for: "t", text: "Headline" }), title, h("p", { class: "hint", text: "Up to 120 characters. Say what you need in plain words." })]),
      h("div", { class: "field" }, [h("label", { for: "b", text: "What happened and what you need" }), body, h("p", { class: "hint", text: "Up to 2000 characters. Include the amount you are hoping for." })]),
      h("div", { class: "field" }, [h("label", { for: "p", text: V3 ? "Proof link" : "Proof" }), proof, h("p", { class: "hint", text: V3 ? "Where people can see the document, such as a shared photo or PDF. You can fix it until your first vouch or deposit, then it is locked. Up to 500 characters." : "A link to a bill, letter, report or photo, or a hash of a document. Up to 500 characters. Everyone can see it." })]),
      V3 ? h("div", { class: "field" }, [h("label", { for: "pd", text: "Proof document" }), docFile, docNote]) : null,
      h("p", { class: "hint", text: "You can have one open post at a time." }),
      actionButtons("Publish need", "CreatePost", function () {
        var t = title.value.trim(), b = body.value.trim(), pr = proof.value.trim();
        if (!t) return { error: "Add a headline." };
        if (!b) return { error: "Describe what you need." };
        if (!pr) return { error: "Add proof. Posts without it are not accepted." };
        if (V3) {
          if (!docHash) return { error: "Attach the proof document. Its fingerprint is saved so it cannot be swapped later." };
          return { func: "CreatePost", args: [t, b, pr, docHash], send: 0 };
        }
        return { func: "CreatePost", args: [t, b, pr], send: 0 };
      }, 0, function () { location.hash = "#/"; }, { disabledReason: reason })
    ]));
  }

  function viewAccount() {
    app.textContent = "";
    var page = h("div", { class: "page" }, [h("h1", { text: "Your account" })]);
    app.appendChild(page);

    function fail(el, e) { el.className = "form-note bad"; el.textContent = (e && e.message) || "That did not work."; }

    if (!state.address) {
      loadLib().catch(function () {}); // start downloading the signing code now
      var note = h("p", { class: "form-note", "aria-live": "polite" });
      page.appendChild(h("p", { class: "lead", text: "You need an account to post, give or vouch. Making one here takes a few seconds and needs no extension." }));
      var make = h("button", { class: "btn", type: "button", text: "Create an account here" });
      make.addEventListener("click", async function () {
        make.disabled = true; note.className = "form-note"; note.textContent = "Making your key. This can take a few seconds…";
        try { await createLocal(); drawWallet(); refreshBalance(); viewAccount(); }
        catch (e) { fail(note, e); make.disabled = false; }
      });
      page.appendChild(h("section", { class: "panel" }, [
        h("h2", { text: "New here" }),
        h("p", { text: "The site makes a key on this device. Its 24-word phrase stays in this browser. Anyone with the phrase controls the account, so this is for small testnet amounts only." }),
        make, note
      ]));

      var phrase = h("textarea", { id: "ph", rows: "3", autocomplete: "off", spellcheck: "false" });
      var rnote = h("p", { class: "form-note", "aria-live": "polite" });
      var rbtn = h("button", { class: "btn", type: "button", text: "Restore account" });
      rbtn.addEventListener("click", async function () {
        rbtn.disabled = true; rnote.className = "form-note"; rnote.textContent = "Working on it. This can take 10 to 20 seconds on a phone. Please wait…";
        try { await restoreLocal(phrase.value); phrase.value = ""; drawWallet(); refreshBalance(); viewAccount(); }
        catch (e) { fail(rnote, e); rbtn.disabled = false; }
      });
      page.appendChild(h("section", { class: "panel" }, [
        h("h2", { text: "Already have a phrase" }),
        h("div", { class: "field" }, [h("label", { for: "ph", text: "Your 24 words" }), phrase, h("p", { class: "hint", text: "Stays in this browser. Nothing is sent anywhere." })]),
        rbtn, rnote
      ]));

      if (adenaReady()) {
        page.appendChild(h("section", { class: "panel" }, [
          h("h2", { text: "Use the Adena wallet" }),
          h("p", { text: "Adena was found in this browser. It keeps the key and asks you to confirm each action." }),
          h("button", { class: "btn", type: "button", text: "Connect Adena", onclick: async function () { await connectAdena(); if (state.address) viewAccount(); } })
        ]));
      }
      return;
    }

    page.appendChild(h("p", { class: "lead", text: state.mode === "local" ? "Your key lives in this browser." : "Signed in with the Adena wallet." }));
    var info = h("section", { class: "panel" }, [
      h("h2", { text: "Address" }),
      h("p", { class: "muted", text: state.address }),
      h("button", { class: "btn small ghost", type: "button", text: "Copy address", onclick: function () { copy(state.address, "Address copied."); } })
    ]);
    page.appendChild(info);

    if (state.mode === "local") {
      if (state.fresh) {
        page.appendChild(h("section", { class: "panel" }, [
          h("h2", { text: "Save your phrase now" }),
          h("p", { text: "These 24 words are the only way to get this account back on another device or after clearing your browser. Write them down and keep them private." }),
          h("p", { class: "phrase", text: state.fresh }),
          h("button", { class: "btn small ghost", type: "button", text: "Copy phrase", onclick: function () { copy(state.fresh, "Phrase copied. Paste it somewhere safe."); } }),
          h("button", { class: "btn small ghost", type: "button", text: "I saved it", onclick: function () { state.fresh = ""; viewAccount(); } })
        ]));
      }
      var bal = h("p", { text: state.balance === null || state.balance === undefined ? "Balance unknown." : "Balance: " + gnot(state.balance) });
      page.appendChild(h("section", { class: "panel" }, [
        h("h2", { text: "Fund it" }),
        bal,
        h("p", { text: "Every action costs a small fee, about 1 GNOT. Copy your address, then ask the testnet faucet for free test GNOT." }),
        h("a", { class: "btn small", href: C.faucetUrl || "https://faucet.gno.land", target: "_blank", rel: "noopener noreferrer", text: "Open the faucet" }),
        h("button", { class: "btn small ghost", type: "button", text: "Refresh balance", onclick: async function () { await refreshBalance(); viewAccount(); } })
      ]));
      page.appendChild(h("section", { class: "panel" }, [
        h("h2", { text: "Backup and removal" }),
        h("button", { class: "btn small ghost", type: "button", text: "Show my phrase", onclick: function () {
          var p = stored(KEY_STORE);
          var out = this.parentNode.querySelector(".phrase");
          if (out) { out.remove(); this.textContent = "Show my phrase"; return; }
          this.parentNode.appendChild(h("p", { class: "phrase", text: p || "No phrase found." }));
          this.textContent = "Hide my phrase";
        } }),
        h("button", { class: "btn small ghost", type: "button", text: "Remove this key from this device", onclick: function () {
          if (confirm("This deletes the key from this browser. Without your 24 words you cannot get the account back. Continue?")) forgetKey();
        } })
      ]));
    } else {
      page.appendChild(h("p", {}, [h("button", { class: "btn small ghost", type: "button", text: "Sign out", onclick: signOut })]));
    }
  }

  function inTelegram() {
    var w = window.Telegram && window.Telegram.WebApp;
    return !!(w && w.initData);
  }

  async function verifyWithTelegram(btn, note) {
    var w = window.Telegram.WebApp;
    btn.disabled = true; note.className = "form-note"; note.textContent = "Checking with Telegram…";
    try {
      var res = await fetch(C.verifyPath || "/api/verify", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData: w.initData, address: state.address })
      });
      var out = await res.json().catch(function () { return {}; });
      if (out.verified) {
        note.textContent = "You are verified. You can vouch now." + (out.funded ? " A little GNOT was added for fees." : "");
        await new Promise(function (r) { setTimeout(r, 2500); });
        await refreshMe(); refreshBalance(); viewVerify();
        return;
      }
      note.className = "form-note bad";
      note.textContent = (out.message || out.error || "Verification did not go through.") + (out.detail ? " [" + out.detail + "]" : "");
      btn.disabled = false;
    } catch (e) {
      note.className = "form-note bad";
      note.textContent = "Could not reach the verifier. Try again in a moment.";
      btn.disabled = false;
    }
  }

  async function viewVerify() {
    app.textContent = "";
    var status = h("p", { class: "muted", text: state.address ? "Checking your status…" : "Sign in to see your status." });
    var page = h("div", { class: "page" }, [
      h("h1", { text: "Become a voucher" }),
      h("p", { class: "lead", text: "Only verified members can vouch. This keeps fake posts from vouching for themselves." }),
      h("p", { text: "You need a Telegram account that is at least 4 years old. One Telegram account can verify one address, so nobody can vouch twice with spare accounts." }),
      h("ol", {}, [
        h("li", { text: "Open this site from our Telegram bot." }),
        h("li", { text: "Create an account here, or sign in to the one you have." }),
        h("li", { text: "Tap Verify with Telegram." }),
        h("li", { text: "Your status below changes to verified." })
      ]),
      h("p", { class: "hint", text: "Telegram does not publish account creation dates, so the age check is an estimate based on your account number. The chain stores only a scrambled code of your Telegram ID, never your name or number." }),
      h("div", { class: "panel" }, [h("h2", { text: "Your status" }), status])
    ]);
    app.appendChild(page);
    var panel = page.querySelector(".panel");

    if (!state.address) {
      panel.appendChild(h("p", {}, [h("a", { class: "btn", href: "#/account", text: "Sign in or create an account" })]));
      return;
    }
    panel.appendChild(h("p", { class: "muted", text: state.address }));
    await refreshMe();
    drawWallet();
    var verified = !!(state.me && state.me.eligible);
    status.textContent = state.me ? (verified ? "Verified. You can vouch." : "Not verified yet.") : "Could not read your status from the chain.";
    if (verified) return;

    if (inTelegram()) {
      var note = h("p", { class: "form-note", "aria-live": "polite" });
      var btn = h("button", { class: "btn", type: "button", text: "Verify with Telegram" });
      btn.addEventListener("click", function () { verifyWithTelegram(btn, note); });
      panel.appendChild(h("div", { class: "action" }, [btn, note]));
    } else if (C.verifierUrl) {
      panel.appendChild(h("p", { text: "Verification happens inside Telegram. Open the bot, then come back to this page from there." }));
      panel.appendChild(h("p", {}, [h("a", { class: "btn", href: C.verifierUrl, target: "_blank", rel: "noopener noreferrer", text: "Open the bot in Telegram" })]));
    } else {
      panel.appendChild(h("p", { class: "hint", text: "The Telegram bot has not been set up yet." }));
    }
  }

  // ----------------------------------------------------------------- router

  function route() {
    var token = ++renderToken;
    var hash = location.hash.replace(/^#/, "") || "/";
    var m;
    document.querySelectorAll("nav a").forEach(function (a) { a.removeAttribute("aria-current"); });
    function mark(name) {
      var a = document.querySelector('nav a[data-nav="' + name + '"]');
      if (a) a.setAttribute("aria-current", "page");
    }
    if (hash === "/new") { mark("new"); viewNew(); }
    else if (hash === "/account") { mark("account"); viewAccount(); }
    else if (hash === "/verify") { mark("verify"); viewVerify(); }
    else if ((m = hash.match(/^\/post\/(\d+)$/))) { viewPost(parseInt(m[1], 10), token); }
    else { mark("home"); viewHome(token); }
    window.scrollTo(0, 0);
  }

  // ------------------------------------------------------------------- boot

  function boot() {
    var fr = document.getElementById("foot-realm");
    if (fr) fr.textContent = C.realm + " on " + C.chainId;
    drawWallet();
    resume().then(function () { drawWallet(); route(); });
    // A link like t.me/<bot>?startapp=post_7 opens that post inside Telegram.
    try {
      var tw = window.Telegram && window.Telegram.WebApp;
      var sp = tw && tw.initDataUnsafe && tw.initDataUnsafe.start_param;
      var m = sp && /^post_(\d{1,9})$/.exec(sp);
      if (m && !location.hash) location.hash = "#/post/" + m[1];
      if (tw && tw.ready) tw.ready();
    } catch (e) { /* not inside Telegram */ }
    window.addEventListener("hashchange", route);
    route();
  }

  boot();
})();
