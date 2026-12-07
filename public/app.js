    const fmt = (n, digits = 2) => (n === null || n === undefined ? "—" : Number(n).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }));
    const fmtUsd = (n) => (n === null || n === undefined ? "—" : "$" + fmt(n, 2));
    const fmtBtc = (n) => (n === null || n === undefined ? "—" : Number(n).toFixed(8));
    // dd/MM/yyyy everywhere. A bare "YYYY-MM-DD" is a UTC date (reformatted, no
    // timezone shift); a full ISO timestamp is shown in the browser's local time.
    const pad2 = (n) => String(n).padStart(2, "0");
    const fmtDate = (v) => {
      if (!v) return "—";
      if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v.split("-").reverse().join("/");
      const t = new Date(v);
      return `${pad2(t.getDate())}/${pad2(t.getMonth() + 1)}/${t.getFullYear()}`;
    };
    const fmtDateTime = (v) => { const t = new Date(v); return `${fmtDate(v)} ${pad2(t.getHours())}:${pad2(t.getMinutes())}`; };
    const startedAt = document.getElementById("started-at");
    if (startedAt && !Number.isNaN(Date.parse(startedAt.dateTime))) startedAt.textContent = fmtDateTime(startedAt.dateTime);
    const escapeText = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

    function tile(label, value, cls = "", minor = false) {
      const div = document.createElement("div");
      div.className = minor ? "tile minor" : "tile";
      div.innerHTML = `<div class="label">${label}</div><div class="value ${cls}">${value}</div>`;
      return div;
    }

    const fmtPnl = (t) => {
      if (t.pnlUsdt === null || t.pnlUsdt === undefined) return "—";
      const sign = t.pnlUsdt >= 0 ? "+" : "−";
      return `${sign}${fmtUsd(Math.abs(t.pnlUsdt))} (${sign}${Math.abs(t.pnlPct).toFixed(2)}%)`;
    };

    // green up, red down, plain at zero (judged on the 2 decimals shown)
    const pnlClass = (t) => {
      const v = Math.round((t.pnlUsdt ?? 0) * 100);
      return v > 0 ? "pos" : v < 0 ? "neg" : "";
    };

    function renderTiles(t) {
      const el = document.getElementById("tiles");
      el.innerHTML = "";
      // headline figures first, the counters in a quieter second row
      const pnl = fmtPnl(t).replace(/ \((.*)\)$/, "<small>$1</small>");
      el.appendChild(tile("Invested", fmtUsd(t.totalInvestedUsdt)));
      el.appendChild(tile("BTC accumulated", fmtBtc(t.totalBtc)));
      el.appendChild(tile("Average price", t.weightedAvgPrice ? fmtUsd(t.weightedAvgPrice) : "—"));
      el.appendChild(tile("Revenue", pnl, pnlClass(t)));
      el.appendChild(tile("Latest price", t.latestMarketPrice ? fmtUsd(t.latestMarketPrice) : "—", "", true));
      el.appendChild(tile("Purchases", t.confirmedCount, "", true));
      el.appendChild(tile("Failures", t.failedCount, t.failedCount > 0 ? "neg" : "", true));
      el.appendChild(tile("Total gas", fmtUsd(t.totalGasUsd), "", true));
    }

    function renderBanner(control) {
      const banner = document.getElementById("banner");
      if (control.paused) {
        banner.classList.add("visible");
        const since = control.pausedAt ? fmtDateTime(control.pausedAt) : "unknown date";
        const until = control.pausedUntil ? ` until ${fmtDateTime(control.pausedUntil)}` : "";
        banner.textContent = `DCA paused since ${since}${until}${control.reason ? " — " + control.reason : ""}`;
      } else {
        banner.classList.remove("visible");
      }
      document.getElementById("control-status").textContent = control.paused ? "Status: paused" : "Status: active";
      document.getElementById("btn-pause").disabled = control.paused;
      document.getElementById("btn-resume").disabled = !control.paused;
    }

    function statusLabel(run) {
      if (run.status === "FAILED" || run.status === "PAUSED") {
        return `<span class="status ${escapeText(run.status)}">${escapeText(run.status)}</span><div class="reason">${escapeText(run.error ?? "")}</div>`;
      }
      return `<span class="status ${escapeText(run.status)}">${escapeText(run.status)}</span>`;
    }

    function dateLabel(run) {
      return run.manualId ? `${escapeText(fmtDate(run.date))} <span class="tag">manual</span>` : escapeText(fmtDate(run.date));
    }

    const showAllFailed = document.getElementById("show-all-failed");
    const FAILED_VISIBILITY_MS = 24 * 60 * 60 * 1000;
    let allRuns = [];
    let failureExpiryTimer;
    let serverOffsetMs = 0; // server clock minus this browser's, so a skewed clock hides nothing
    showAllFailed.addEventListener("change", () => renderRows(allRuns));
    // timers stall while the device sleeps: expire old failures again on wake
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && allRuns.length) renderRows(allRuns);
    });

    // per-purchase revenue: BTC bought valued at the latest price (same one as the Revenue tile) minus what it cost
    let latestPrice = null;
    function runRevenue(r) {
      if (r.status !== "CONFIRMED" || !latestPrice || !r.amountIn || !r.amountOut) return "—";
      const cost = Number(r.amountIn) / 1e6;
      const pnl = (Number(r.amountOut) / 1e8) * latestPrice - cost;
      const sign = pnl >= 0 ? "+" : "−";
      const cls = Math.round(pnl * 100) > 0 ? "pos" : Math.round(pnl * 100) < 0 ? "neg" : "";
      return `<span class="${cls}">${sign}${fmtUsd(Math.abs(pnl))}<br><small>${sign}${Math.abs((pnl / cost) * 100).toFixed(2)}%</small></span>`;
    }

    function renderRows(all) {
      allRuns = all;
      clearTimeout(failureExpiryTimer);
      const now = Date.now() + serverOffsetMs;
      let nextExpiry = Infinity;
      const runs = all.filter((run) => {
        if (showAllFailed.checked || run.status !== "FAILED") return true;
        // Older records only have the manual creation time or scheduled UTC date.
        const failedAt = Date.parse(run.failedAt ?? run.createdAt ?? run.date);
        const age = now - failedAt;
        if (!(age < FAILED_VISIBILITY_MS)) return false;
        nextExpiry = Math.min(nextExpiry, failedAt + FAILED_VISIBILITY_MS);
        return true;
      });
      if (Number.isFinite(nextExpiry)) {
        failureExpiryTimer = setTimeout(() => renderRows(allRuns), Math.min(nextExpiry - now, FAILED_VISIBILITY_MS));
      }
      const tbody = document.getElementById("rows");
      if (runs.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="empty">${allRuns.length ? "older failures are hidden — tick “Show all failures” to see them" : "no records yet"}</td></tr>`;
        return;
      }
      tbody.innerHTML = runs
        .map((r) => {
          const txLink = r.txHash
            && /^0x[a-fA-F0-9]{64}$/.test(r.txHash) ? `<a href="https://polygonscan.com/tx/${r.txHash}" target="_blank" rel="noopener">${r.txHash.slice(0, 10)}…</a>`
            : "—";
          const usdt = r.amountIn ? (Number(r.amountIn) / 1e6).toFixed(2) : "—";
          const btc = r.amountOut ? (Number(r.amountOut) / 1e8).toFixed(8) : "—";
          return `<tr>
            <td>${dateLabel(r)}</td>
            <td>${statusLabel(r)}</td>
            <td>${usdt}</td>
            <td>${btc}</td>
            <td>${r.effectivePrice ? fmtUsd(r.effectivePrice) : "—"}</td>
            <td>${runRevenue(r)}</td>
            <td>${txLink}</td>
          </tr>`;
        })
        .join("");
    }

    let strategies = [];
    let selected = null;
    let maxRunTotal = "1000";
    let dailyTotal = "0";
    const strategyName = (s) => s.label ?? `#${s.id}`;
    const today = () => new Date().toISOString().slice(0, 10);
    // same rule the server applies to a manual buy: active or paused, not past its end date
    const buyable = (s) => (s.status === "active" || s.status === "paused") && (!s.endDate || s.endDate >= today());
    const buyStatus = document.getElementById("buy-status");
    const btnBuy = document.getElementById("btn-buy");
    let buying = false;

    const menu = document.getElementById("strategy-menu");
    const menuButton = document.getElementById("btn-strategy-menu");
    menu.addEventListener("beforetoggle", (event) => {
      if (event.newState !== "open") return;
      const r = menuButton.getBoundingClientRect();
      menu.style.top = `${r.bottom + scrollY + 4}px`;
      menu.style.left = `${Math.max(8, Math.min(r.left, document.documentElement.clientWidth - 198)) + scrollX}px`;
    });
    menu.addEventListener("click", (event) => { if (event.target.closest("button") && menu.matches(":popover-open")) menu.hidePopover(); });

    // F5: one card per strategy, filtered by status (default: active only).
    // F10: home lists the cards; a card opens its own page (#s/<id>).
    const filterBox = document.getElementById("strategy-filter");
    const shownStatuses = () => new Set([...filterBox.querySelectorAll("input:checked")].map((i) => i.value));
    filterBox.addEventListener("change", renderTabs);
    document.getElementById("btn-new-strategy").addEventListener("click", () => openStrategyDialog(null));

    // go to a view; re-render when already there (hashchange wouldn't fire)
    const go = (hash) => { if (location.hash === hash || (hash === "" && location.hash === "#")) load(); else location.hash = hash; };

    function card(s) {
      const el = document.createElement("button");
      el.className = "card" + (s.status === "active" ? "" : " dim");
      const head = document.createElement("div");
      head.className = "head";
      const name = document.createElement("span");
      name.textContent = strategyName(s);
      const badge = document.createElement("span");
      badge.className = `status ${s.status}`;
      badge.textContent = s.status;
      head.append(name, badge);
      const t = s.tiles;
      // headline: invested (left) and revenue (right), like an exchange's strategy card
      const big = document.createElement("div");
      big.className = "big";
      const sign = (t.pnlUsdt ?? 0) >= 0 ? "+" : "−";
      big.innerHTML = `<div><small>Invested (USDT0)</small><strong>${escapeText(fmt(t.totalInvestedUsdt))}</strong></div>`
        + `<div><small>Revenue (USDT0)</small><strong class="${pnlClass(t)}">${t.pnlUsdt == null ? "—" : sign + escapeText(fmt(Math.abs(t.pnlUsdt)))}</strong>`
        + (t.pnlUsdt == null ? "" : `<span class="${pnlClass(t)}">${sign}${Math.abs(t.pnlPct).toFixed(2)}%</span>`) + `</div>`;
      const list = document.createElement("dl");
      const rows = [
        ["BTC", fmtBtc(t.totalBtc)],
        ["Avg price", t.weightedAvgPrice ? fmtUsd(t.weightedAvgPrice) : "—"],
        ["Per day", `${s.amount} USDT0`],
      ];
      if (s.maxTotal) rows.push(["Max total", `${s.maxTotal} USDT0`]);
      if (s.endDate) rows.push(["Ends", fmtDate(s.endDate)]);
      if (s.stoppedAt) rows.push(["Completed", fmtDate(s.stoppedAt)]);
      for (const [k, v] of rows) {
        const dt = document.createElement("dt");
        dt.textContent = k;
        const dd = document.createElement("dd");
        dd.textContent = v;
        list.append(dt, dd);
      }
      el.append(head, big);
      // progress toward the max total, when the strategy has one
      if (s.maxTotal && Number(s.maxTotal) > 0) {
        const bar = document.createElement("div");
        bar.className = "progress";
        bar.setAttribute("role", "progressbar");
        bar.setAttribute("aria-label", "Invested of max total");
        const pct = Math.min(100, (Number(t.totalInvestedUsdt) / Number(s.maxTotal)) * 100);
        bar.setAttribute("aria-valuenow", pct.toFixed(0));
        const fill = document.createElement("div");
        fill.style.width = `${pct}%`;
        bar.appendChild(fill);
        el.appendChild(bar);
      }
      el.appendChild(list);
      el.type = "button";
      el.addEventListener("click", () => go(`#s/${s.id}`));
      return el;
    }

    // strategy page header: name, status and its rules (the figures live in the tiles)
    function renderStrategyHead(s) {
      const head = document.createElement("div");
      head.className = "strategy-head";
      const name = document.createElement("h2");
      name.textContent = strategyName(s);
      const badge = document.createElement("span");
      badge.className = `status ${s.status}`;
      badge.textContent = s.status;
      head.append(name, badge);
      const meta = document.createElement("div");
      meta.className = "meta";
      const items = [["Per day", `${s.amount} USDT0`]];
      if (s.maxTotal) items.push(["Max total", `${s.maxTotal} USDT0`]);
      if (s.endDate) items.push(["Ends", fmtDate(s.endDate)]);
      if (s.stoppedAt) items.push(["Completed", fmtDate(s.stoppedAt)]);
      items.push(["WBTC to", s.destination ?? "DCA wallet"]);
      for (const [k, v] of items) {
        const span = document.createElement("span");
        const b = document.createElement(v === s.destination ? "code" : "b");
        b.textContent = v;
        span.append(`${k} `, b);
        meta.appendChild(span);
      }
      const parts = [head, meta];
      // F17: one daily swap, one recipient -- active strategies must share a destination
      const today = new Date().toISOString().slice(0, 10);
      const active = strategies.filter((x) => x.status === "active" && (!x.endDate || x.endDate >= today));
      if (s.status === "active" && new Set(active.map((x) => x.destination ?? "")).size > 1) {
        const warn = document.createElement("p");
        warn.className = "reason";
        warn.textContent = "Active strategies have different WBTC destinations: the daily swap lands in the DCA wallet and a separate transfer (extra gas, charged to those strategies) sends each share to its destination.";
        parts.push(warn);
      }
      document.getElementById("strategy-head").replaceChildren(...parts);
    }

    function renderTabs() {
      const s = strategies.find((x) => x.id === selected);
      const cards = document.getElementById("cards");
      // home is just the cards; tiles and history live on each strategy's page
      document.getElementById("home-head").hidden = Boolean(s);
      cards.hidden = Boolean(s);
      for (const id of ["strategy-back", "strategy-head", "strategy-bar", "strategy-detail"]) document.getElementById(id).hidden = !s;
      if (!s) {
        const visible = strategies.filter((x) => shownStatuses().has(x.status));
        cards.replaceChildren(...visible.map((x) => card(x)));
        if (visible.length === 0) {
          const empty = document.createElement("p");
          empty.className = "reason empty";
          empty.textContent = "No strategies match the filter.";
          cards.appendChild(empty);
        }
        return;
      }
      renderStrategyHead(s);
      // one primary action (buy into this strategy), the rest in the "⋯" menu
      document.getElementById("btn-strategy-pause").hidden = s.status !== "active";
      const resume = document.getElementById("btn-strategy-resume");
      resume.hidden = s.status === "active";
      resume.textContent = s.status === "completed" ? "Reactivate" : "Resume strategy";
      document.getElementById("btn-strategy-stop").hidden = s.status === "completed";
      document.getElementById("btn-strategy-delete").hidden = s.status !== "completed";
      btnBuy.hidden = !buyable(s);
      btnBuy.disabled = buying;
      btnBuy.textContent = `Buy ${s.amount} USDT0 now`;
    }

    async function load() {
      const sres = await fetch("/api/strategies");
      if (sres.status === 401) return showLogin();
      if (!sres.ok) throw new Error(`Could not load strategies (${sres.status})`);
      const sdata = await sres.json();
      strategies = sdata.strategies;
      maxRunTotal = sdata.maxRunTotal;
      dailyTotal = sdata.dailyTotal;
      if (selected !== null && !strategies.some((s) => s.id === selected)) return go(""); // deleted or bad link
      renderTabs();
      const res = await fetch(selected === null ? "/api/history" : `/api/history?strategy=${selected}`);
      if (!res.ok) throw new Error(`Could not load history (${res.status})`);
      const data = await res.json();
      renderTiles(data.tiles);
      latestPrice = data.tiles.latestMarketPrice;
      renderBanner(data.control);
      renderTransfers(data.transfers);
      serverOffsetMs = Date.parse(data.serverNow) - Date.now();
      renderRows(data.runs);
    }

    // Mixed WBTC destinations: transfers not yet CONFIRMED, with a TOTP retry for the retryable failures and a TOTP cancel for pending/failed ones.
    const RETRYABLE = ["reverted", "nonce_consumed", "insufficient_wbtc"];
    const IN_FLIGHT = ["PENDING", "SENDING", "BROADCAST"];
    let transfers = [];
    function renderTransfers(list) {
      transfers = list ?? [];
      document.getElementById("transfers-banner").classList.toggle("visible", transfers.length > 0);
      document.getElementById("transfers-list").replaceChildren(...transfers.map((t) => {
        const row = document.createElement("div");
        if (t.status === "FAILED") row.className = "danger";
        const dest = `${t.destination.slice(0, 6)}…${t.destination.slice(-4)}`;
        row.textContent = `${fmtDate(t.date)} · ${dest} · ${(Number(t.amount) / 1e8).toFixed(8)} BTC · ${t.status}${t.failure ? ` (${t.failure})` : ""}${t.error ? ` — ${t.error}` : ""}`;
        if (t.txHash && /^0x[a-fA-F0-9]{64}$/.test(t.txHash)) {
          const a = document.createElement("a");
          a.href = `https://polygonscan.com/tx/${t.txHash}`;
          a.target = "_blank";
          a.rel = "noopener";
          a.textContent = `${t.txHash.slice(0, 10)}…`;
          row.append(" ", a);
        }
        if (t.status === "FAILED" && RETRYABLE.includes(t.failure)) {
          const btn = document.createElement("button");
          btn.textContent = "Retry";
          btn.addEventListener("click", () => retryTransfer(t, btn));
          row.append(btn);
        }
        if (t.status === "PENDING" || t.status === "FAILED") {
          const btn = document.createElement("button");
          btn.textContent = "Cancel";
          btn.addEventListener("click", () => cancelTransfer(t, btn));
          row.append(btn);
        }
        return row;
      }));
    }

    async function retryTransfer(t, btn) {
      if (!confirm(`Send ${(Number(t.amount) / 1e8).toFixed(8)} BTC to ${t.destination} now? This sends a real transaction.`)) return;
      btn.disabled = true;
      const res = await withTotp((totp) => api(`/api/transfers/${t.id}/retry`, totp ? { totp } : {}));
      if (!res.ok) { btn.disabled = false; return strategyError(res); }
      watchTransfer(t.id);
    }

    async function cancelTransfer(t, btn) {
      if (!confirm(`Cancel sending ${(Number(t.amount) / 1e8).toFixed(8)} BTC to ${t.destination}? It will never be sent: the WBTC stays in the DCA wallet.`)) return;
      btn.disabled = true;
      const res = await withTotp((totp) => api(`/api/transfers/${t.id}/cancel`, totp ? { totp } : {}));
      if (!res.ok) { btn.disabled = false; return strategyError(res); }
      load();
    }

    async function watchTransfer(id) {
      await load();
      if (IN_FLIGHT.includes(transfers.find((x) => x.id === id)?.status)) setTimeout(() => watchTransfer(id), 3000);
    }

    async function setPaused(paused) {
      const res = await withTotp((totp) => api(paused ? "/api/pause" : "/api/resume", totp ? { totp } : {}));
      if (!res.ok) return strategyError(res);
      load();
    }

    async function watchBuy() {
      const res = await fetch("/api/buy");
      if (!res.ok) return;
      const state = await res.json();
      buying = state.running;
      btnBuy.disabled = buying;
      if (state.kind === "transfers") {
        buyStatus.textContent = state.running ? "Sending WBTC transfers..." : "";
        if (state.running) setTimeout(watchBuy, 3000);
      } else if (state.running) {
        buyStatus.textContent = `Buying ${state.amount} USDT0... (usually under a minute)`;
        setTimeout(watchBuy, 3000);
      } else if (state.exitCode !== null) {
        buyStatus.textContent = state.exitCode === 0 ? `Manual buy of ${state.amount} USDT0 done -- see the history.` : `Manual buy of ${state.amount} USDT0 failed -- see the history for the reason.`;
        load();
      }
    }

    // F8: a manual buy spends the selected strategy's own amount (the server
    // takes only what's left if that would pass its max total).
    btnBuy.addEventListener("click", async () => {
      const s = strategies.find((x) => x.id === selected);
      if (!s || !buyable(s)) return;
      const strategyId = s.id;
      if (!confirm(`Buy BTC with ${s.amount} USDT0 now, into "${strategyName(s)}"? This sends a real transaction.`)) return;
      const res = await withTotp((totp) => api("/api/buy", totp ? { strategyId, totp } : { strategyId }));
      if (!res.ok) { buyStatus.textContent = (await res.json()).error ?? `error ${res.status}`; return; }
      watchBuy();
    });

    document.getElementById("btn-pause").addEventListener("click", () => setPaused(true));
    document.getElementById("btn-resume").addEventListener("click", () => setPaused(false));

    watchBuy();

// ---------------------------------------------------------------- authenticator (F1a)

async function api(path, body, method = "POST") {
  return fetch(path, {
    method,
    headers: { "Content-Type": "application/json", "X-Dca-App": "1" },
    body: JSON.stringify(body ?? {}),
  });
}

const authMsg = document.getElementById("auth-msg");
const lockSvg = (d) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="${d}"/></svg>`;
const ICON_LOCK = lockSvg("M8 11V7a4 4 0 0 1 8 0v4");
const ICON_UNLOCK = lockSvg("M8 11V7a4 4 0 0 1 7.8-1.2");
let elevationTimer = null;

function renderElevation(elevatedUntil, serverNow) {
  const label = document.getElementById("elevation-label");
  const unlockForm = document.getElementById("form-unlock");
  const lockBtn = document.getElementById("btn-lock");
  const expiresAt = performance.now() + (elevatedUntil ? new Date(elevatedUntil) - new Date(serverNow) : 0);
  clearInterval(elevationTimer);
  const tick = () => {
    const left = elevatedUntil ? Math.ceil((expiresAt - performance.now()) / 60000) : 0;
    const open = left > 0;
    label.innerHTML = `${open ? ICON_UNLOCK : ICON_LOCK}${open ? `Unlocked · ${left} min left` : "Locked"}`;
    const indicator = document.getElementById("lock-indicator");
    indicator.innerHTML = open ? `${ICON_UNLOCK}${left} min` : `${ICON_LOCK}<span class="label-wide">Locked</span>`;
    indicator.classList.toggle("open", open);
    unlockForm.hidden = open;
    lockBtn.hidden = !open;
    if (!open) clearInterval(elevationTimer);
  };
  tick();
  if (elevatedUntil) elevationTimer = setInterval(tick, 15000);
}

async function loadAuth() {
  const res = await fetch("/api/auth", { cache: "no-store" });
  if (!res.ok) return;
  const state = await res.json();
  document.getElementById("totp-setup").hidden = state.totpEnrolled;
  document.getElementById("totp-ready").hidden = !state.totpEnrolled;
  document.getElementById("lock-indicator").hidden = !state.totpEnrolled;
  document.getElementById("session-label").textContent = state.sessionExpiresAt ? `Logged in until ${fmtDate(state.sessionExpiresAt)}` : "";
  if (state.totpEnrolled) renderElevation(state.elevatedUntil, state.serverNow);
  authMsg.textContent = state.lockedUntil ? `Too many wrong codes -- locked until ${fmtDateTime(state.lockedUntil)}.` : "";
}

async function withTotp(send) {
  let res = await send();
  if (res.status === 403) {
    const body = await res.clone().json().catch(() => ({}));
    if (body.totpRequired) {
      const code = prompt("Authenticator code (6 digits):");
      if (!code) return res;
      res = await send(code.trim());
    }
  }
  await loadAuth().catch(() => {}); // status refresh must not hide the action's result
  return res;
}

async function strategyError(res) {
  const body = await res.json().catch(() => ({}));
  alert(body.error ?? `error ${res.status}`);
}

async function patchStrategy(body) {
  const id = selected;
  const res = await withTotp((totp) => api(`/api/strategies/${id}`, totp ? { ...body, totp } : body, "PATCH"));
  if (!res.ok) return strategyError(res);
  load();
}

document.getElementById("btn-strategy-pause").addEventListener("click", () => patchStrategy({ status: "paused" }));
document.getElementById("btn-strategy-resume").addEventListener("click", () => patchStrategy({ status: "active" }));
document.getElementById("btn-strategy-edit").addEventListener("click", () => openStrategyDialog(strategies.find((s) => s.id === selected)));
document.getElementById("btn-strategy-stop").addEventListener("click", () => {
  const s = strategies.find((x) => x.id === selected);
  if (s && confirm(`Complete "${strategyName(s)}"? It stops buying and its history stays; you can reactivate it later.`)) patchStrategy({ status: "completed" });
});
document.getElementById("btn-strategy-delete").addEventListener("click", async () => {
  const s = strategies.find((x) => x.id === selected);
  if (!s) return;
  const name = strategyName(s);
  if (prompt(`This permanently deletes the history of "${name}". Type ${name} to confirm:`) !== name) return;
  const res = await withTotp((totp) => api(`/api/strategies/${s.id}`, totp ? { totp } : {}, "DELETE"));
  if (!res.ok) return strategyError(res);
  go("");
});

const dialog = document.getElementById("strategy-dialog");
let editing = null;

function openStrategyDialog(s) {
  editing = s;
  document.getElementById("strategy-dialog-title").textContent = s ? `Edit ${strategyName(s)}` : "New strategy";
  document.getElementById("sf-label").value = s?.label ?? "";
  const amount = document.getElementById("sf-amount");
  amount.value = s?.amount ?? "";
  const end = document.getElementById("sf-end");
  end.value = s?.endDate ?? "";
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10); // UTC
  // an unchanged past end date must not block editing other fields; the server refuses any new date before tomorrow
  end.min = end.value && end.value < tomorrow ? end.value : tomorrow;
  const max = document.getElementById("sf-max");
  max.value = s?.maxTotal ?? "";
  max.setCustomValidity(""); // a verdict from the previous dialog
  document.getElementById("sf-dest").value = s?.destination ?? "";
  checkDestination();
  const room = Number(maxRunTotal) - Number(dailyTotal) + (s?.status === "active" ? Number(s.amount) : 0);
  amount.max = String(Math.max(0, Math.min(Number(maxRunTotal), room)));
  document.getElementById("sf-hint").textContent = `Daily total of active strategies: ${dailyTotal} of ${maxRunTotal} USDT0 per run.`;
  document.getElementById("sf-msg").textContent = "";
  dialog.showModal();
  amount.focus();
}

// F17: live checksum check of the destination field. The rules live on the
// server (validation.ts parseDestination); the browser only shows the verdict
// and blocks Save while it's invalid. No auto-fix of the casing: correcting
// it here would defeat the checksum.
const destInput = document.getElementById("sf-dest");
const destStatus = document.getElementById("sf-dest-status");
let destCheck = Promise.resolve();
let destSeq = 0;
let destTimer = null;

function checkDestination() {
  clearTimeout(destTimer);
  destTimer = null;
  const value = destInput.value.trim();
  const seq = ++destSeq;
  if (!value) {
    destInput.setCustomValidity("");
    destStatus.className = "hint";
    destStatus.textContent = "";
    destCheck = Promise.resolve();
    return destCheck;
  }
  destInput.setCustomValidity("checking…"); // Save waits for the verdict
  destStatus.className = "hint";
  destStatus.textContent = "Checking…";
  destCheck = api("/api/destination/check", { destination: value })
    .then((res) => (res.ok ? res.json() : { ok: false, error: `check failed (${res.status})` }))
    .catch(() => ({ ok: false, error: "check failed -- connection" }))
    .then((r) => {
      if (seq !== destSeq) return; // a newer keystroke owns the field
      // the field already shows the value -- drop the server's echo of it
      const error = r.ok ? "" : r.error.replace(/^destination: /, "").replace(/^"[^"]*" is not/, "not").replace(/^"[^"]*" /, "").replace(/^./, (c) => c.toUpperCase());
      destInput.setCustomValidity(error);
      destStatus.className = `hint ${r.ok ? "pos" : "danger"}`;
      destStatus.textContent = r.ok ? `✓ Valid checksum: ${r.address}` : `✗ ${error}`;
    });
  return destCheck;
}

destInput.addEventListener("input", () => {
  clearTimeout(destTimer);
  destTimer = setTimeout(checkDestination, 250);
});

function maxTotalToUnits(value) {
  if (!/^\d+(\.\d{1,6})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(6, "0"));
}

const maxInput = document.getElementById("sf-max");
maxInput.addEventListener("input", () => {
  const value = maxInput.value.trim();
  const units = maxTotalToUnits(value);
  const invested = BigInt(editing?.tiles?.totalInvestedUnits ?? "0");
  const unchanged = units === maxTotalToUnits(editing?.maxTotal ?? "");
  let error = "";
  if (value !== "" && units === null) {
    error = "Enter a decimal with up to 6 fractional digits.";
  } else if (units !== null && !unchanged && units <= invested) {
    error = `This strategy already invested ${fmt(editing?.tiles?.totalInvestedUsdt ?? 0, 6)} USDT0 -- a new max total must be above that, or empty for no cap.`;
  }
  maxInput.setCustomValidity(error);
});

// click anywhere on the date field opens the calendar, not just the small icon
document.getElementById("sf-end").addEventListener("click", (event) => {
  try { event.target.showPicker(); } catch { /* older browsers: the icon still opens it */ }
});
document.getElementById("sf-cancel").addEventListener("click", () => dialog.close());
document.getElementById("strategy-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (destTimer !== null) await checkDestination(); // typed and saved within the debounce
  await destCheck;
  if (!event.target.reportValidity()) return;
  const body = {
    label: document.getElementById("sf-label").value,
    amount: document.getElementById("sf-amount").value.trim(),
    endDate: document.getElementById("sf-end").value || null,
    maxTotal: document.getElementById("sf-max").value.trim() || null,
  };
  if (editing && body.endDate === editing.endDate) delete body.endDate;
  const destination = document.getElementById("sf-dest").value.trim();
  const destChanged = destination !== (editing?.destination ?? "");
  if (destChanged && destination && !confirm(`Send this strategy's WBTC to ${destination}?\n\nCheck it character by character: WBTC sent to a wrong address is lost.`)) return;
  const res = await withTotp((totp) => editing
    ? api(`/api/strategies/${editing.id}`, totp ? { ...body, totp } : body, "PATCH")
    : api("/api/strategies", totp ? { ...body, totp } : body));
  const msg = document.getElementById("sf-msg");
  if (!res.ok) {
    const response = await res.json().catch(() => ({}));
    msg.textContent = response.error ?? `error ${res.status}`;
    return;
  }
  const saved = await res.json();
  if (destChanged) {
    // separate TOTP-gated route (F17); the window opened above usually covers it
    editing = { ...saved, tiles: editing?.tiles };
    const destRes = await withTotp((totp) => api(`/api/strategies/${saved.id}/destination`, totp ? { destination, totp } : { destination }));
    if (!destRes.ok) {
      msg.textContent = `Saved, but the destination was not: ${(await destRes.json().catch(() => ({}))).error ?? `error ${destRes.status}`}`;
      return;
    }
  }
  dialog.close();
  go(`#s/${saved.id}`);
});

async function showError(res) {
  const body = await res.json().catch(() => ({}));
  authMsg.textContent = body.error ?? `error ${res.status}`;
}

document.getElementById("btn-totp-setup").addEventListener("click", async () => {
  const res = await api("/api/totp/setup");
  if (!res.ok) return showError(res);
  const { secret, uri } = await res.json();
  const qr = qrcode(0, "M");
  qr.addData(uri);
  qr.make();
  document.getElementById("totp-qr").innerHTML = qr.createSvgTag(4, 2);
  document.getElementById("totp-secret").textContent = secret.replace(/(.{4})/g, "$1 ").trim();
  document.getElementById("totp-enrol").hidden = false;
  document.getElementById("btn-totp-setup").hidden = true;
});

document.getElementById("form-totp-confirm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!event.target.reportValidity()) return;
  const res = await api("/api/totp/confirm", { totp: document.getElementById("totp-confirm-code").value.trim() });
  if (!res.ok) return showError(res);
  document.getElementById("totp-qr").innerHTML = "";
  document.getElementById("totp-secret").textContent = "";
  authMsg.textContent = "Authenticator set up.";
  loadAuth();
});

document.getElementById("form-unlock").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!event.target.reportValidity()) return;
  const input = document.getElementById("unlock-code");
  const res = await api("/api/unlock", { totp: input.value.trim() });
  input.value = "";
  if (!res.ok) return showError(res);
  loadAuth();
});

document.getElementById("btn-lock").addEventListener("click", async () => {
  await api("/api/lock");
  loadAuth();
});

loadAuth();

// ---------------------------------------------------------------- login (F6)

function showLogin() {
  document.getElementById("app").hidden = true;
  document.getElementById("top-actions").hidden = true;
  document.getElementById("login-form").hidden = false;
  document.getElementById("login-password").focus();
}

document.getElementById("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!event.target.reportValidity()) return;
  const code = document.getElementById("login-code");
  const res = await api("/api/login", { password: document.getElementById("login-password").value, totp: code.value.trim() || undefined });
  code.value = "";
  if (res.ok) return location.reload();
  const body = await res.json().catch(() => ({}));
  document.getElementById("login-msg").textContent = body.totpRequired ? "Enter the 6-digit code from your authenticator." : body.error ?? `error ${res.status}`;
  (body.totpRequired ? code : document.getElementById("login-password")).focus();
});

for (const [id, path, question] of [["btn-logout", "/api/logout", null], ["btn-logout-all", "/api/logout-all", "Log out on every device?"]]) {
  document.getElementById(id).addEventListener("click", async () => {
    if (question && !confirm(question)) return;
    await api(path);
    location.reload();
  });
}

// ---------------------------------------------------------------- wallet health (F7)

// F10: one summary line (worst status + nearest "runs out"); the details open
// on their own only when something needs attention.
const HEALTH_RANK = { ok: 0, warning: 1, critical: 2 };

async function loadHealth() {
  const el = document.getElementById("health");
  const summary = document.getElementById("health-summary");
  const box = document.getElementById("health-box");
  const res = await fetch("/api/balance").catch(() => null);
  const b = res?.ok ? await res.json() : { available: false };
  if (!b.available) {
    summary.innerHTML = `<span class="warning"><span class="dot" aria-hidden="true"></span>Wallet health unavailable</span>`;
    el.innerHTML = `<span class="reason">Balances unavailable right now (RPC unreachable or not configured).</span>`;
    box.open = true;
    return;
  }
  const h = b.health;
  const covers = (item) => item.runwayDays === null ? "" : ` · covers ${item.runwayDays} day${item.runwayDays === 1 ? "" : "s"}${item.runsOutOn ? ` (runs out ${fmtDateTime(item.runsOutOn)})` : ""}`;
  const allowance = Number(b.allowance) > 1e12 ? "unlimited" : `${fmt(b.allowance)} USDT0`;
  const rows = [
    [h.tokenIn.status, `USDT0: ${fmt(b.tokenIn)} for ${fmt(b.dailyNeed)}/day${covers(h.tokenIn)}`],
    [h.gas.status, `POL (gas): ${fmt(b.pol, 4)}${b.avgGasPol ? ` · ~${fmt(b.avgGasPol, 4)} per day${b.transfersPerDay ? ` (swap + ${b.transfersPerDay} transfer${b.transfersPerDay > 1 ? "s" : ""})` : ""}` : ""}${covers(h.gas)}${h.gas.status === "critical" ? ` · below the ${b.minPol} POL minimum` : ""}`],
    [h.allowance.status, `Allowance to Permit2: ${allowance}${h.allowance.status === "warning" ? " · the next run approves again (extra gas)" : ""}`],
  ];
  el.innerHTML = rows.map(([status, text]) => `<div class="${escapeText(status)}"><span class="dot" aria-hidden="true"></span>${escapeText(text)} <span class="reason">(${escapeText(status)})</span></div>`).join("")
    + `<span class="reason">read ${fmtDateTime(b.readAt)}</span>`;
  const worst = [h.tokenIn, h.gas, h.allowance].reduce((w, item) => (HEALTH_RANK[item.status] > HEALTH_RANK[w] ? item.status : w), "ok");
  const runsOut = [h.tokenIn.runsOutOn, h.gas.runsOutOn].filter(Boolean).sort()[0]; // same ISO format, so string order = time order
  summary.innerHTML = `<span class="${escapeText(worst)}"><span class="dot" aria-hidden="true"></span>Wallet ${worst === "ok" ? "ok" : escapeText(worst)}</span>`
    + (runsOut ? ` <span class="reason">· runs out ${fmtDateTime(runsOut)}</span>` : "");
  box.open = worst !== "ok";
}

loadHealth();

// ---------------------------------------------------------------- settings (F1c)

const SETTING_KEYS = ["maxSlippagePct", "maxPriceImpactPct", "maxOracleDeviationPct", "approvalDays", "minPolBalance"];

function renderWalletAddress(value) {
  const address = typeof value === "string" && /^0x[a-fA-F0-9]{40}$/.test(value) ? value : null;
  document.getElementById("wallet-address").textContent = address ?? "not set";
  const link = document.getElementById("wallet-link");
  link.hidden = !address;
  if (address) link.href = `https://polygonscan.com/address/${address}`;
  else link.removeAttribute("href");
  return address;
}

async function loadSettingsPanel() {
  const res = await fetch("/api/settings");
  if (!res.ok) return;
  const data = await res.json();
  const { settings, caps, setupIssues } = data;
  renderWalletAddress(data.walletAddress);
  // Caps come from the server (validation.ts) -- the browser enforces them natively.
  for (const key of SETTING_KEYS) {
    const input = document.getElementById(`st-${key}`);
    input.min = caps[key].min;
    input.max = caps[key].max;
    input.step = caps[key].step;
    if (settings) input.value = settings[key];
  }
  document.getElementById("report-mode").value = data.reportMode;
  document.getElementById("alert-days").value = data.alertDays;
  document.getElementById("report-note").textContent = data.reportConfigured ? "" : "Email is not configured on the server (Resend key and recipient), so nothing is sent either way.";
  const banner = document.getElementById("setup-banner");
  banner.classList.toggle("visible", setupIssues.length > 0);
  banner.textContent = setupIssues.length ? `Setup incomplete -- the bot won't buy until fixed: ${setupIssues.join("; ")}.` : "";
}

document.getElementById("settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!event.target.reportValidity()) return;
  const body = { runTime: "00:00" }; // fixed: the scheduled run is always 00:00 UTC, not editable in the app
  for (const key of SETTING_KEYS) body[key] = Number(document.getElementById(`st-${key}`).value);
  const res = await withTotp((totp) => api("/api/settings", totp ? { ...body, totp } : body));
  const msg = document.getElementById("st-msg");
  if (!res.ok) {
    msg.textContent = (await res.json().catch(() => ({}))).error ?? `error ${res.status}`;
    return;
  }
  msg.textContent = "Saved.";
  loadSettingsPanel();
});

document.getElementById("report-mode").addEventListener("change", async (event) => {
  const mode = event.target.value;
  const msg = document.getElementById("report-msg");
  const res = await api("/api/report", { mode });
  msg.textContent = res.ok ? "Saved." : (await res.json().catch(() => ({}))).error ?? `error ${res.status}`;
  loadSettingsPanel(); // re-read the stored value: a refused change snaps the select back
});

document.getElementById("alert-days").addEventListener("change", async (event) => {
  const msg = document.getElementById("report-msg");
  if (!event.target.reportValidity()) return;
  const res = await api("/api/report", { alertDays: Number(event.target.value) });
  msg.textContent = res.ok ? "Saved." : (await res.json().catch(() => ({}))).error ?? `error ${res.status}`;
  loadSettingsPanel();
});

document.getElementById("key-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = document.getElementById("key-input");
  let privateKey = input.value.trim();
  input.value = "";
  if (!confirm("Replace the DCA wallet's key? Purchases will come from the new address from now on.")) {
    privateKey = "";
    return;
  }

  const msg = document.getElementById("key-msg");
  msg.textContent = "Replacing key…";
  try {
    const res = await withTotp((totp) => api("/api/key", totp ? { privateKey, totp } : { privateKey }));
    privateKey = "";
    if (!res.ok) {
      msg.textContent = res.status === 400 ? "Invalid private key. Use 0x followed by 64 hex characters."
        : res.status === 403 ? "Unlock with your authenticator and try again."
        : res.status === 409 ? "A purchase is in progress. Try again after it finishes."
        : `Key replacement failed (${res.status}).`;
      return;
    }
    const { walletAddress } = await res.json();
    const address = renderWalletAddress(walletAddress);
    msg.textContent = address ? `Key replaced. New address: ${address}` : "Key replaced, but the address could not be displayed. Refresh the page.";
    loadSettingsPanel();
    loadHealth();
  } catch {
    msg.textContent = "Key replacement failed. Check your connection and try again.";
  } finally {
    privateKey = "";
  }
});

loadSettingsPanel();

// ---------------------------------------------------------------- views (F10)
// Hash routes, no reload, browser back works: "" home (cards + all history),
// #s/<id> one strategy's page, #settings the admin panels. Banners sit outside.
// #settings opens a modal over whatever page was showing; closing it (✕, Esc)
// swaps the #settings history entry back to that page.
const settingsDialog = document.getElementById("view-settings");
let pageHash = "";
const syncView = () => {
  if (location.hash === "#settings") {
    if (!settingsDialog.open) { settingsDialog.showModal(); settingsDialog.scrollTop = 0; }
    load();
    return;
  }
  if (settingsDialog.open) settingsDialog.close();
  pageHash = location.hash;
  const m = /^#s\/(\d+)$/.exec(location.hash);
  selected = m ? Number(m[1]) : null;
  load();
  scrollTo(0, 0);
};
settingsDialog.addEventListener("close", () => { if (location.hash === "#settings") location.replace(pageHash || "#"); });
document.getElementById("settings-close").addEventListener("click", () => settingsDialog.close());
window.addEventListener("hashchange", syncView);
syncView();

// ---------------------------------------------------------------- PWA (F11)
// The worker caches the static shell only (sw.js); data always comes from the
// server, so offline the page shows this banner instead of looking live.
const offlineBanner = document.getElementById("offline-banner");
const syncOffline = () => offlineBanner.classList.toggle("visible", !navigator.onLine);
window.addEventListener("online", syncOffline);
window.addEventListener("offline", syncOffline);
syncOffline();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
