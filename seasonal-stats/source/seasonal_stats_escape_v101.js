(function () {
    "use strict";
    // Zone: loaded from players_list.vxml (Escape menu -> Players tab), a layout that HUD packs
    // such as HUD++ do not override. Builds the team-rank panel at runtime with $.CreatePanel,
    // so no other addon layout needs to be replaced.
    // Roster sources, in order:
    //   1) the pregame ranked summary, if this layout is already loaded before the match starts;
    //   2) row-by-row profile-card probing in the Escape menu (works for spectators and late joiners).
    var PROBE_DELAYS = [0.05, 0.15, 0.3, 0.6];
    var root = $.GetContextPanel();
    var bridgeBase = "__BRIDGE_BASE__";
    var rankNames = __RANK_NAMES__;
    var ROMAN = ["", "I", "II", "III", "IV", "V", "VI"];
    var roster = null, signature = "", result = null;
    var request = "", generation = 0, pending = false, pendingSignature = "", pendingIds = null;
    var retryAt = 0, cache = {}, cacheOrder = [], bridge = null;
    var summary = null, nextSummaryLook = 0;
    var shownImages = { team1: "", team2: "" }, lastRenderKey = "";
    var probe = null, probeToken = 0, probeAccounts = {}, probeTries = {}, nextProbeAt = 0, probedRoster = null;
    var ui = null, playersTabPanel = null, playersTabContentsPanel = null;
    function valid(panel) { return !!(panel && panel.IsValid && panel.IsValid()); }
    function integer(value) { return typeof value === "number" && isFinite(value) && value >= 0 && value % 1 === 0; }
    function account(value) {
        value = String(value === undefined || value === null ? "" : value).trim();
        return /^[1-9][0-9]{0,9}$/.test(value) && Number(value) <= 4294967295 ? value : "";
    }
    function plural(value, one, few, many) {
        var tail = value % 100, last = value % 10;
        if (tail >= 11 && tail <= 14) { return many; }
        if (last === 1) { return one; }
        return last >= 2 && last <= 4 ? few : many;
    }
    function formatPoints(points) {
        return String(points).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " " + plural(points, "очко", "очка", "очков");
    }
    function validBadge(value) {
        return integer(value) && Math.floor(value / 10) >= 1 && Math.floor(value / 10) <= 11 &&
            value % 10 >= 1 && value % 10 <= 6;
    }
    function validXp(xp) {
        if (!Array.isArray(xp) || xp.length !== 6) { return false; }
        for (var i = 0; i < xp.length; i++) {
            if (!integer(xp[i]) || xp[i] < 1 || xp[i] > 1000000) { return false; }
        }
        return true;
    }
    function hasClass(panel, name) {
        try { return !!(valid(panel) && panel.BHasClass && panel.BHasClass(name)); } catch (ignore) { return false; }
    }
    function parentOf(panel) {
        try { return panel.GetParent ? panel.GetParent() : null; } catch (ignore) { return null; }
    }
    function documentRoot() {
        var current = root, top = root, depth = 0;
        while (valid(current) && depth++ < 32) {
            top = current;
            var parent = parentOf(current);
            if (!valid(parent) || parent === current) { break; }
            current = parent;
        }
        return top;
    }
    function hudRoot() {
        var panel = root, depth = 0;
        while (valid(panel) && depth++ < 32) {
            if (panel.paneltype === "CitadelHud") { return panel; }
            panel = parentOf(panel);
        }
        return null;
    }
    function escapeRoot() {
        var panel = root, depth = 0;
        while (valid(panel) && depth++ < 32) {
            if (panel.paneltype === "CitadelHudEscapeMenu") { return panel; }
            panel = parentOf(panel);
        }
        return documentRoot();
    }
    function findInEscape(id) {
        var escape = escapeRoot();
        if (!valid(escape) || !escape.FindChildTraverse) { return null; }
        try { return escape.FindChildTraverse(id); } catch (ignore) { return null; }
    }
    function menuOpen() {
        var hud = hudRoot();
        // While the Escape menu is closed the HTML bridge stays idle; requests start on ESC.
        return valid(hud) ? hasClass(hud, "ShowEscapeMenu") : true;
    }
    function childCount(panel) {
        try { return valid(panel) && panel.GetChildCount ? panel.GetChildCount() : 0; } catch (ignore) { return 0; }
    }
    function childAt(panel, index) {
        try { return panel.GetChild(index); } catch (ignore) { return null; }
    }
    function findByClass(panel, className) {
        try {
            var list = valid(panel) && panel.FindChildrenWithClassTraverse ? panel.FindChildrenWithClassTraverse(className) : null;
            return list && list.length ? list[0] : null;
        } catch (ignore) { return null; }
    }
    function cleanText(panel) {
        if (!valid(panel)) { return ""; }
        var value = "";
        try { value = String(panel.text || "").trim(); } catch (ignore) { return ""; }
        return !value || value.charAt(0) === "{" || /[{}]/.test(value) ? "" : value;
    }
    function buildRoster(team1, team2) {
        if (!Array.isArray(team1) || !Array.isArray(team2) || team1.length !== 6 || team2.length !== 6) { return null; }
        var a = [], b = [], seen = {}, i, id;
        for (i = 0; i < 6; i++) {
            id = account(team1[i]);
            if (!id || seen[id]) { return null; }
            seen[id] = true; a.push(id);
        }
        for (i = 0; i < 6; i++) {
            id = account(team2[i]);
            if (!id || seen[id]) { return null; }
            seen[id] = true; b.push(id);
        }
        return { signature: a.join(",") + "|" + b.join(","), roster: { team1: a, team2: b } };
    }
    function panelAccount(panel) {
        if (!valid(panel)) { return ""; }
        var value = "";
        try { value = panel.accountid; } catch (ignore) {}
        var id = account(value);
        if (id) { return id; }
        try { id = account(panel.GetAttributeString("accountid", "")); if (id) { return id; } } catch (ignore) {}
        try { id = account(panel.GetAttributeString("account_id", "")); if (id) { return id; } } catch (ignore) {}
        return "";
    }
    function readTeam(container) {
        var ids = [];
        if (!valid(container)) { return ids; }
        var count = Math.min(childCount(container), 16);
        for (var i = 0; i < count; i++) {
            var player = childAt(container, i);
            if (!valid(player)) { continue; }
            var user = null;
            try { user = player.FindChildTraverse ? player.FindChildTraverse("UserName") : null; } catch (ignore) {}
            var id = panelAccount(user);
            if (!id) {
                var avatar = null;
                try { avatar = player.FindChildTraverse ? player.FindChildTraverse("AvatarImage") : null; } catch (ignore) {}
                id = panelAccount(avatar);
            }
            if (id) { ids.push(id); }
        }
        return ids;
    }
    function readSummaryRoster(target) {
        if (!valid(target)) { return null; }
        var t1 = null, t2 = null;
        try {
            t1 = target.FindChildTraverse("Team1Players");
            t2 = target.FindChildTraverse("Team2Players");
        } catch (ignore) { return null; }
        return buildRoster(readTeam(t1), readTeam(t2));
    }
    // Players list (this layout): two Team blocks with six CitadelPlayersListEntry rows each.
    function teamInfo() {
        var teamsPanel = null;
        try { teamsPanel = root.FindChildTraverse ? root.FindChildTraverse("Teams") : null; } catch (ignore) { teamsPanel = null; }
        if (!valid(teamsPanel)) { return null; }
        var teams = [], count = Math.min(childCount(teamsPanel), 4);
        for (var i = 0; i < count; i++) {
            var team = childAt(teamsPanel, i);
            if (!valid(team)) { continue; }
            var entries = null;
            try { entries = team.FindChildTraverse("TeamEntries"); } catch (ignore) {}
            if (!valid(entries)) { continue; }
            var name = cleanText(findByClass(team, "TeamName"));
            var rows = [], rowCount = Math.min(childCount(entries), 16);
            for (var j = 0; j < rowCount; j++) {
                var row = childAt(entries, j);
                if (!valid(row)) { continue; }
                var type = "";
                try { type = row.paneltype || ""; } catch (ignore) {}
                if (type && type !== "CitadelPlayersListEntry") { continue; }
                var main = null;
                try { main = row.FindChildTraverse("MainContents"); } catch (ignore) {}
                if (!valid(main)) { continue; }
                var playerName = cleanText(findByClass(main, "PlayerName"));
                rows.push({ row: row, main: main, key: teams.length + ":" + rows.length + ":" + playerName, name: playerName });
            }
            if (rows.length) { teams.push({ name: name, rows: rows }); }
        }
        return {
            teams: teams,
            valid: teams.length === 2 && teams[0].rows.length === 6 && teams[1].rows.length === 6
        };
    }
    function playersTabSelected() {
        if (!valid(playersTabPanel)) { playersTabPanel = findInEscape("PlayersTab"); }
        if (!valid(playersTabContentsPanel)) { playersTabContentsPanel = findInEscape("PlayersTabContents"); }
        var items = [playersTabPanel, playersTabContentsPanel];
        for (var i = 0; i < items.length; i++) {
            var item = items[i];
            if (valid(item) && typeof item.IsSelected === "function") {
                try { return !!item.IsSelected(); } catch (ignore) {}
            }
        }
        return true;
    }
    function listCards() {
        var doc = documentRoot(), out = [];
        if (!valid(doc)) { return out; }
        var queue = [doc], head = 0;
        while (head < queue.length && head < 8000) {
            var panel = queue[head++];
            if (!valid(panel)) { continue; }
            var type = "";
            try { type = panel.paneltype || ""; } catch (ignore) {}
            if (type === "CitadelProfileCard") { out.push(panel); continue; }
            var count = Math.min(childCount(panel), 64);
            for (var i = 0; i < count && queue.length < 8000; i++) {
                var child = childAt(panel, i);
                if (valid(child)) { queue.push(child); }
            }
        }
        return out;
    }
    function cardAccount(card) {
        if (!valid(card)) { return ""; }
        var label = null;
        try { label = card.FindChildTraverse("SeasonalStatsAccount"); } catch (ignore) {}
        var id = account(cleanText(label));
        if (id) { return id; }
        var user = null;
        try { user = card.FindChildTraverse("UserName"); } catch (ignore) {}
        id = panelAccount(user);
        if (id) { return id; }
        // Visible account label fallback when "show account IDs" is enabled in the game options.
        var box = null;
        try { box = card.FindChildTraverse("AccountID"); } catch (ignore) {}
        if (valid(box)) {
            var textValue = cleanText(findByClass(box, "AccountID")) || cleanText(box);
            var match = /(^|\D)(\d{5,10})(?!\d)/.exec(textValue);
            if (match && account(match[2])) { return match[2]; }
        }
        return "";
    }
    function snapshotCards() {
        var cards = listCards(), out = [];
        for (var i = 0; i < cards.length; i++) { out.push({ card: cards[i], id: cardAccount(cards[i]) }); }
        return out;
    }
    function freshCardAccount(before) {
        var cards = listCards(), first = "", count = 0;
        for (var i = 0; i < cards.length; i++) {
            var card = cards[i], prevId = null;
            for (var j = 0; j < before.length; j++) {
                if (before[j].card === card) { prevId = before[j].id; break; }
            }
            var id = cardAccount(card);
            if (!id || prevId === id) { continue; }
            // New card, or a reused card whose displayed player changed.
            if (!first) { first = id; } else if (first !== id) { return ""; }
            count++;
        }
        return count >= 1 ? first : "";
    }
    function dismissMenus() {
        try {
            if (typeof DismissAllContextMenus === "function") { DismissAllContextMenus(); }
            else { $.DispatchEvent("DismissAllContextMenus"); }
        } catch (ignore) {}
        try {
            if (typeof DropInputFocus === "function") { DropInputFocus(); }
            else { $.DispatchEvent("DropInputFocus"); }
        } catch (ignore) {}
    }
    function finalizeProbed(info) {
        var ids = [[], []], seen = {};
        for (var t = 0; t < 2; t++) {
            for (var i = 0; i < info.teams[t].rows.length; i++) {
                var accountValue = probeAccounts[info.teams[t].rows[i].key];
                if (!accountValue || seen[accountValue]) { continue; }
                seen[accountValue] = true;
                ids[t].push(accountValue);
            }
        }
        if (ids[0].length !== 6 || ids[1].length !== 6) { return false; }
        probedRoster = {
            signature: ids[0].join(",") + "|" + ids[1].join(",") + "|probe",
            roster: { team1: ids[0], team2: ids[1] }
        };
        return true;
    }
    function abortProbe() {
        if (probe) {
            if (probe.current && probe.current.item) {
                var currentKey = probe.current.item.key;
                if (probeTries[currentKey]) { probeTries[currentKey]--; }
            }
            probeToken++; probe = null; dismissMenus();
        }
        nextProbeAt = Date.now() + 1000;
    }
    function probeNextRow(token) {
        if (!probe || probe.token !== token) { return; }
        if (!menuOpen() || !playersTabSelected()) { abortProbe(); return; }
        var active = probe;
        while (active.cursor < active.queue.length && probeAccounts[active.queue[active.cursor].key]) { active.cursor++; }
        if (active.cursor >= active.queue.length) {
            probe = null;
            if (finalizeProbed(active.info)) { nextProbeAt = 0; return; }
            var hasRetries = false;
            for (var t = 0; t < active.info.teams.length; t++) {
                for (var i = 0; i < active.info.teams[t].rows.length; i++) {
                    var key = active.info.teams[t].rows[i].key;
                    if (!probeAccounts[key] && (probeTries[key] || 0) < 2) { hasRetries = true; }
                }
            }
            if (hasRetries) {
                nextProbeAt = Date.now() + 300;
            } else {
                // Give failed rows another chance later; already probed accounts are kept.
                for (var tried in probeTries) {
                    if (Object.prototype.hasOwnProperty.call(probeTries, tried)) { delete probeTries[tried]; }
                }
                nextProbeAt = Date.now() + 5000;
            }
            return;
        }
        var item = active.queue[active.cursor];
        probeTries[item.key] = (probeTries[item.key] || 0) + 1;
        active.current = { item: item, before: snapshotCards() };
        try {
            $.DispatchEvent("Activated", item.main, "mouse");
        } catch (ignore) {
            active.current = null; active.cursor++;
            $.Schedule(0.05, function () { probeNextRow(token); });
            return;
        }
        $.Schedule(PROBE_DELAYS[0], function () { checkProbe(token, 0); });
    }
    function checkProbe(token, step) {
        if (!probe || probe.token !== token) { return; }
        if (!menuOpen() || !playersTabSelected()) { abortProbe(); return; }
        var active = probe, current = active.current;
        if (!current) { return; }
        var found = freshCardAccount(current.before);
        if (found) {
            probeAccounts[current.item.key] = found;
            active.current = null; active.cursor++;
            dismissMenus();
            $.Schedule(0.08, function () { if (probe && probe.token === token) { probeNextRow(token); } });
            return;
        }
        step++;
        if (step < PROBE_DELAYS.length) {
            var delay = PROBE_DELAYS[step] - PROBE_DELAYS[step - 1];
            $.Schedule(delay, function () { checkProbe(token, step); });
            return;
        }
        // Timed out on this row; dismiss and move on. It is retried in a later round.
        active.current = null; active.cursor++;
        dismissMenus();
        $.Schedule(0.08, function () { if (probe && probe.token === token) { probeNextRow(token); } });
    }
    function startProbing(info) {
        var token = ++probeToken, queue = [];
        for (var t = 0; t < info.teams.length; t++) {
            for (var i = 0; i < info.teams[t].rows.length; i++) {
                var item = info.teams[t].rows[i];
                if (!probeAccounts[item.key] && (probeTries[item.key] || 0) < 2) { queue.push(item); }
            }
        }
        probe = { token: token, info: info, queue: queue, cursor: 0, current: null };
        probeNextRow(token);
    }
    // ---------- runtime-built panel (no layout override needed) ----------
    function applyStyle(panel, styles) {
        if (!valid(panel) || !panel.style) { return; }
        for (var key in styles) {
            if (Object.prototype.hasOwnProperty.call(styles, key)) {
                try { panel.style[key] = styles[key]; } catch (ignore) {}
            }
        }
    }
    function createPanel(type, parent, id, styles) {
        if (!valid(parent)) { return null; }
        var panel = null;
        try { panel = $.CreatePanel(type, parent, id); } catch (ignore) { panel = null; }
        if (!valid(panel)) { return null; }
        try { panel.hittest = false; } catch (ignore) {}
        if (styles) { applyStyle(panel, styles); }
        return panel;
    }
    function buildUi() {
        if (ui && valid(ui.panel)) { return ui; }
        var host = parentOf(root);
        if (!valid(host)) { return null; }
        // TabContents has no flow-children by default: without "down" the panel and PlayersList overlap.
        applyStyle(host, { flowChildren: "down" });
        var panel = createPanel("Panel", host, "SeasonalStatsTeamRank", {
            flowChildren: "right", width: "400px", horizontalAlign: "right", marginRight: "16px", marginBottom: "8px",
            visibility: "collapse"
        });
        if (!valid(panel)) { return null; }
        function buildCard(side, caption, color, radius) {
            var card = createPanel("Panel", panel, "SeasonalStatsTeamRank" + side + "Card", {
                flowChildren: "down", width: "50%", padding: "5px 10px", backgroundColor: "#1c2530f0",
                borderRadius: radius, borderLeft: "3px solid " + color
            });
            var label = createPanel("Label", card, "SeasonalStatsTeamRank" + side + "Label", {
                fontSize: "10px", fontWeight: "bold", letterSpacing: "0.5px", color: color, width: "100%",
                textOverflow: "ellipsis", whiteSpace: "nowrap"
            });
            if (valid(label)) { try { label.text = caption; } catch (ignore) {} }
            var row = createPanel("Panel", card, "SeasonalStatsTeamRank" + side + "Row", {
                flowChildren: "right", width: "100%", marginTop: "2px"
            });
            var image = createPanel("Image", row, "SeasonalStatsTeamRank" + side + "Image", {
                width: "28px", height: "24px", marginRight: "6px", verticalAlign: "center", visibility: "collapse"
            });
            var column = createPanel("Panel", row, "SeasonalStatsTeamRank" + side + "Column", {
                flowChildren: "down", width: "fill-parent-flow(1.0)", verticalAlign: "center"
            });
            var name = createPanel("Label", column, "SeasonalStatsTeamRank" + side + "Name", {
                fontSize: "13px", fontWeight: "bold", color: "#ffefd7", width: "100%",
                textOverflow: "ellipsis", whiteSpace: "nowrap"
            });
            if (valid(name)) { try { name.text = "—"; } catch (ignore) {} }
            var points = createPanel("Label", column, "SeasonalStatsTeamRank" + side + "Points", {
                fontSize: "11px", color: "#ffefd7a6", width: "100%", whiteSpace: "nowrap"
            });
            return { card: card, label: label, image: image, name: name, points: points };
        }
        var team1 = buildCard("Team1", "КОМАНДА 1", "#fbdca0", "4px 0px 0px 4px");
        var team2 = buildCard("Team2", "КОМАНДА 2", "#bdcbff", "0px 4px 4px 0px");
        if (host.MoveChildBefore) {
            try { host.MoveChildBefore(panel, root); } catch (ignore) {}
        }
        var escape = escapeRoot(), bridgePanel = null;
        if (valid(escape)) {
            bridgePanel = createPanel("CitadelHTMLPanel", escape, "SeasonalStatsRankBridge", {
                width: "260px", height: "24px", visibility: "collapse"
            });
            if (valid(bridgePanel)) { try { bridgePanel.visible = false; } catch (ignore) {} }
        }
        ui = { panel: panel, team1: team1, team2: team2, bridge: bridgePanel };
        return ui;
    }
    function setComponent(component, name, value) {
        if (valid(component) && component.text !== value) {
            try { component.text = value; } catch (ignore) {}
        }
    }
    function setComponentImage(component, url, slot) {
        if (!valid(component) || shownImages[slot] === url) { return; }
        shownImages[slot] = url;
        try { component.SetImage(url); component.style.visibility = "visible"; } catch (ignore) {
            try { component.style.visibility = "collapse"; } catch (ignore2) {}
        }
    }
    function resolveBridge() {
        if (valid(bridge)) { return bridge; }
        var built = buildUi();
        bridge = built && valid(built.bridge) ? built.bridge : null;
        if (valid(bridge)) {
            $.RegisterEventHandler("HTMLTitle", bridge, function () { accept(arguments.length > 1 ? arguments[1] : arguments[0]); });
            $.RegisterEventHandler("HTMLURLChanged", bridge, function () {
                var value = arguments.length > 1 ? arguments[1] : arguments[0];
                if (typeof value !== "string" || value.indexOf(bridgeBase + "?") !== 0 || value.indexOf("#") < 0) { return; }
                try { accept(decodeURIComponent(value.slice(value.indexOf("#") + 1))); } catch (ignore) {}
            });
        }
        return bridge;
    }
    function validTeamRank(payload, wanted) {
        if (!payload || payload.kind !== "teamrank") { return false; }
        var season = payload.season;
        if (!season || typeof season !== "object" || typeof season.name !== "string" || season.name.length > 80 ||
                typeof season.key !== "string" || season.key.length > 100 || !integer(season.start) ||
                !integer(season.end) || season.start >= season.end || !validXp(season.xp)) { return false; }
        if (!Array.isArray(payload.players) || payload.players.length > 12) { return false; }
        var seen = {};
        for (var i = 0; i < payload.players.length; i++) {
            var player = payload.players[i];
            if (!player || typeof player !== "object") { return false; }
            var id = account(player.id);
            if (!id || !wanted[id] || seen[id]) { return false; }
            if (!integer(player.points) || player.points > 1000000 || !validBadge(player.badge)) { return false; }
            seen[id] = true;
        }
        return true;
    }
    function accept(message) {
        if (typeof message !== "string" || message.length > 8192 || message.indexOf("DLSWR2:") !== 0) { return; }
        var payload;
        try { payload = JSON.parse(message.slice(7)); } catch (ignore) { return; }
        if (!request || !pending || payload.request !== request) { return; }
        if (payload.kind === "loading") { return; }
        var activeSignature = pendingSignature, wanted = pendingIds;
        request = ""; pending = false;
        if (payload.kind !== "teamrank" || !validTeamRank(payload, wanted)) {
            retryAt = Date.now() + 15000;
            return;
        }
        if (activeSignature !== signature) { return; }
        result = payload;
        cache[activeSignature] = { expires: Date.now() + 300000, result: payload };
        if (cacheOrder.indexOf(activeSignature) < 0) { cacheOrder.push(activeSignature); }
        while (cacheOrder.length > 12) { delete cache[cacheOrder.shift()]; }
        retryAt = 0; lastRenderKey = "";
        render();
    }
    function fetchRanks() {
        buildUi();
        if (!signature || !roster || pending) { return; }
        var ids = roster.team1.concat(roster.team2);
        var token = ++generation;
        request = "h" + token + "x" + Math.floor(Math.random() * 2147483647);
        pending = true; pendingSignature = signature; pendingIds = {};
        for (var i = 0; i < ids.length; i++) { pendingIds[ids[i]] = true; }
        bridge = resolveBridge();
        if (!valid(bridge)) {
            request = ""; pending = false; retryAt = Date.now() + 30000;
            return;
        }
        var url = bridgeBase + "?request=" + request + "&protocol=2&v=100&mode=teamrank&accounts=" + ids.join(",");
        try { bridge.SetURL(url); } catch (ignore) {
            request = ""; pending = false; retryAt = Date.now() + 30000;
            return;
        }
        $.Schedule(20, function () {
            if (!valid(root) || generation !== token || !pending) { return; }
            request = ""; pending = false; retryAt = Date.now() + 30000;
        });
    }
    function rankFromPoints(points, xp) {
        var perTier = 0, i;
        for (i = 0; i < xp.length; i++) { perTier += xp[i]; }
        if (!(perTier > 0)) { return { tier: 1, sub: 1 }; }
        var tier = Math.floor(points / perTier) + 1;
        if (tier >= 11) { return { tier: 11, sub: 6 }; }
        var rest = points - (tier - 1) * perTier, sub = 1, acc = 0;
        for (i = 0; i < 5; i++) {
            if (rest >= acc + xp[i]) { acc += xp[i]; sub++; } else { break; }
        }
        return { tier: tier, sub: sub };
    }
    function teamStats(ids) {
        if (!result || !roster) { return null; }
        var byId = {}, i;
        for (i = 0; i < result.players.length; i++) { byId[result.players[i].id] = result.players[i]; }
        var count = 0, sum = 0;
        for (i = 0; i < ids.length; i++) {
            var player = byId[ids[i]];
            if (player) { count++; sum += player.points; }
        }
        if (!count) { return null; }
        var average = Math.round(sum / count), rank = rankFromPoints(average, result.season.xp);
        return {
            count: count, average: average, tier: rank.tier, sub: rank.sub,
            name: rankNames[rank.tier] + " " + ROMAN[rank.sub],
            points: formatPoints(average),
            image: "https://api.deadlock-api.com/v1/assets/ranks/" + rank.tier + "/" + rank.sub + "/image?format=png"
        };
    }
    function currentView() {
        if (!result || !roster) { return null; }
        var team1 = teamStats(roster.team1), team2 = teamStats(roster.team2);
        return team1 && team2 ? { team1: team1, team2: team2 } : null;
    }
    function viewTeamNames() {
        var names = ["КОМАНДА 1", "КОМАНДА 2"], info = null;
        try { info = teamInfo(); } catch (ignore) { info = null; }
        if (info && info.teams.length === 2) {
            if (info.teams[0].name) { names[0] = info.teams[0].name; }
            if (info.teams[1].name) { names[1] = info.teams[1].name; }
        }
        return names;
    }
    function render() {
        var built = buildUi();
        if (!built) { return; }
        var view = currentView();
        var show = !!view;
        if (view) {
            var names = viewTeamNames();
            var key = names[0] + "|" + view.team1.name + "|" + view.team1.average + "|" +
                names[1] + "|" + view.team2.name + "|" + view.team2.average;
            if (key !== lastRenderKey) {
                lastRenderKey = key;
                setComponent(built.team1.label, "label", names[0]);
                setComponent(built.team2.label, "label", names[1]);
                setComponent(built.team1.name, "name", view.team1.name);
                setComponent(built.team1.points, "points", view.team1.points);
                setComponent(built.team2.name, "name", view.team2.name);
                setComponent(built.team2.points, "points", view.team2.points);
                setComponentImage(built.team1.image, view.team1.image, "team1");
                setComponentImage(built.team2.image, view.team2.image, "team2");
            }
        } else if (lastRenderKey !== "hidden") {
            lastRenderKey = "hidden";
        }
        var wantedVisibility = show ? "visible" : "collapse";
        try { if (built.panel.style.visibility !== wantedVisibility) { built.panel.style.visibility = wantedVisibility; } } catch (ignore) {}
    }
    function applyRoster(next) {
        roster = next.roster; signature = next.signature;
        request = ""; pending = false; generation += 1;
        var cached = cache[signature];
        if (cached && cached.expires > Date.now()) {
            result = cached.result; retryAt = 0;
        } else {
            result = null; retryAt = 0;
        }
        lastRenderKey = "";
    }
    function readRoster() {
        // Source 1: pregame ranked summary, if this layout was already alive before the match started.
        var hud = hudRoot();
        if (valid(hud)) {
            if (!valid(summary) && Date.now() >= nextSummaryLook) {
                try { summary = hud.FindChildTraverse ? hud.FindChildTraverse("RankedPlayerSummary") : null; } catch (ignore) { summary = null; }
                nextSummaryLook = Date.now() + (roster ? 5000 : 250);
            }
            var direct = valid(summary) ? readSummaryRoster(summary) : null;
            if (direct) { return direct; }
        }
        // Source 2: roster learned by probing the Escape menu player rows.
        return probedRoster;
    }
    function poll() {
        var open = menuOpen(), selected = open && playersTabSelected();
        var next = readRoster();
        if (next && next.signature !== signature) { applyRoster(next); }
        if (probe && (!open || !selected)) { abortProbe(); }
        if (!next && open && selected && Date.now() >= nextProbeAt) {
            if (probedRoster) {
                next = probedRoster;
                if (next.signature !== signature) { applyRoster(next); }
            } else if (!probe) {
                var info = teamInfo();
                if (info && info.valid) {
                    if (finalizeProbed(info)) {
                        next = probedRoster;
                        if (next.signature !== signature) { applyRoster(next); }
                    } else {
                        startProbing(info);
                    }
                } else {
                    nextProbeAt = Date.now() + 500;
                }
            }
        }
        if (signature && !pending && Date.now() >= retryAt && open) {
            var cached = cache[signature];
            if (cached && cached.expires > Date.now()) {
                if (result !== cached.result) { result = cached.result; lastRenderKey = ""; }
            } else {
                fetchRanks();
            }
        }
        render();
    }
    function tick() {
        if (!valid(root)) { return; }
        try { buildUi(); } catch (ignore) {}
        try { poll(); } catch (ignore) {}
        $.Schedule(0.25, tick);
    }
    $.Schedule(0.25, tick);
}());
