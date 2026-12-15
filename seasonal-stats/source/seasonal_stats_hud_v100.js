(function () {
    "use strict";
    var root = $.GetContextPanel();
    var bridgeBase = "__BRIDGE_BASE__";
    var rankNames = __RANK_NAMES__;
    var ROMAN = ["", "I", "II", "III", "IV", "V", "VI"];
    var HIDE_CLASSES = ["HudTakeoverEnabled", "GameStatePreGame", "GameStatePreGameWait", "connectedToHeroTesting",
        "GameStateHeroSelection", "GameStateMatchIntro", "GameStatePostGame", "GameStateEnd",
        "connectedToHideout", "InHideout", "inHideoutIntro", "ShowEscapeMenu", "wants_scoreboard", "gScoreboardOpen"];
    var roster = null, signature = "", result = null;
    var request = "", generation = 0, pending = false, pendingSignature = "", pendingIds = null;
    var retryAt = 0, cache = {}, cacheOrder = [], bridge = null, summary = null, nextSummaryLook = 0;
    var shownImages = { friendly: "", enemy: "" }, lastRenderKey = "";
    function valid(panel) { return !!(panel && panel.IsValid && panel.IsValid()); }
    function find(id) {
        try { return root.FindChildTraverse ? root.FindChildTraverse(id) : null; } catch (ignore) { return null; }
    }
    function text(id, value) {
        var panel = find(id);
        if (valid(panel) && panel.text !== value) { panel.text = value; }
    }
    function hasClass(panel, name) {
        try { return !!(valid(panel) && panel.BHasClass && panel.BHasClass(name)); } catch (ignore) { return false; }
    }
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
    function hudRoot() {
        var panel = root, fallback = root, depth = 0;
        while (valid(panel) && depth++ < 24) {
            fallback = panel;
            if (panel.paneltype === "CitadelHud") { return panel; }
            try { panel = panel.GetParent && panel.GetParent(); } catch (ignore) { panel = null; }
        }
        return fallback;
    }
    function hiddenByHud() {
        var panel = root, depth = 0;
        while (valid(panel) && depth++ < 24) {
            for (var i = 0; i < HIDE_CLASSES.length; i++) {
                if (hasClass(panel, HIDE_CLASSES[i])) { return true; }
            }
            try { panel = panel.GetParent && panel.GetParent(); } catch (ignore) { panel = null; }
        }
        return false;
    }
    function findSummary(hud) {
        if (!valid(hud) || !hud.FindChildTraverse) { return null; }
        try { return hud.FindChildTraverse("RankedPlayerSummary"); } catch (ignore) { return null; }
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
        var team = { ids: [], local: false };
        if (!valid(container)) { return team; }
        var count = 0;
        try { count = container.GetChildCount(); } catch (ignore) { return team; }
        for (var i = 0; i < count && i < 16; i++) {
            var player = null;
            try { player = container.GetChild(i); } catch (ignore) { player = null; }
            if (!valid(player)) { continue; }
            var user = null;
            try { user = player.FindChildTraverse ? player.FindChildTraverse("UserName") : null; } catch (ignore) {}
            var id = panelAccount(user);
            if (!id) {
                var avatar = null;
                try { avatar = player.FindChildTraverse ? player.FindChildTraverse("AvatarImage") : null; } catch (ignore) {}
                id = panelAccount(avatar);
            }
            if (!id) { continue; }
            team.ids.push(id);
            if (hasClass(player, "IsLocalPlayer") || hasClass(user, "IsLocalPlayer")) { team.local = true; }
        }
        return team;
    }
    function readRoster(target) {
        if (!valid(target)) { return null; }
        var t1 = null, t2 = null;
        try {
            t1 = target.FindChildTraverse("Team1Players");
            t2 = target.FindChildTraverse("Team2Players");
        } catch (ignore) { return null; }
        var a = readTeam(t1), b = readTeam(t2);
        if (a.ids.length !== 6 || b.ids.length !== 6) { return null; }
        var seen = {}, all = a.ids.concat(b.ids);
        for (var i = 0; i < all.length; i++) {
            if (seen[all[i]]) { return null; }
            seen[all[i]] = true;
        }
        var localTeam = a.local && !b.local ? "team1" : b.local && !a.local ? "team2" : "";
        return {
            signature: "1:" + a.ids.join(",") + "|2:" + b.ids.join(",") + "|" + localTeam,
            roster: { team1: a.ids, team2: b.ids, localTeam: localTeam }
        };
    }
    function resolveBridge() {
        if (valid(bridge)) { return bridge; }
        bridge = find("SeasonalStatsRankBridge");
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
        var swap = roster.localTeam === "team2";
        var friendly = teamStats(swap ? roster.team2 : roster.team1);
        var enemy = teamStats(swap ? roster.team1 : roster.team2);
        if (!friendly || !enemy) { return null; }
        var known = roster.localTeam === "team1" || roster.localTeam === "team2";
        return {
            friendly: friendly, enemy: enemy,
            friendlyLabel: known ? "ВАША КОМАНДА" : "КОМАНДА 1",
            enemyLabel: known ? "СОПЕРНИК" : "КОМАНДА 2"
        };
    }
    function setImage(id, url, slot) {
        if (shownImages[slot] === url) { return; }
        var image = find(id);
        if (!valid(image)) { return; }
        shownImages[slot] = url;
        try { image.SetImage(url); image.visible = true; } catch (ignore) { image.visible = false; }
    }
    function render() {
        var view = currentView();
        var show = !!view && !hiddenByHud();
        if (view) {
            var key = view.friendlyLabel + "|" + view.friendly.name + "|" + view.friendly.average + "|" +
                view.enemyLabel + "|" + view.enemy.name + "|" + view.enemy.average + "|" + show;
            if (key !== lastRenderKey) {
                lastRenderKey = key;
                text("SeasonalStatsTeamRankFriendlyLabel", view.friendlyLabel);
                text("SeasonalStatsTeamRankEnemyLabel", view.enemyLabel);
                text("SeasonalStatsTeamRankFriendlyName", view.friendly.name);
                text("SeasonalStatsTeamRankFriendlyPoints", view.friendly.points);
                text("SeasonalStatsTeamRankEnemyName", view.enemy.name);
                text("SeasonalStatsTeamRankEnemyPoints", view.enemy.points);
                setImage("SeasonalStatsTeamRankFriendlyImage", view.friendly.image, "friendly");
                setImage("SeasonalStatsTeamRankEnemyImage", view.enemy.image, "enemy");
            }
        } else if (lastRenderKey !== "hidden") {
            lastRenderKey = "hidden";
        }
        var panel = find("SeasonalStatsTeamRank");
        if (valid(panel) && panel.visible !== show) { panel.visible = show; }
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
    function poll() {
        var hud = hudRoot();
        if (!valid(summary) && Date.now() >= nextSummaryLook) {
            summary = findSummary(hud);
            // Once the roster is known, only occasional rescans are needed in case a new match recreated the summary.
            nextSummaryLook = Date.now() + (roster ? 2000 : 250);
        }
        if (valid(summary)) {
            var next = readRoster(summary);
            if (next && next.signature !== signature) { applyRoster(next); }
        }
        if (signature && !pending && Date.now() >= retryAt) {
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
        try { poll(); } catch (ignore) {}
        $.Schedule(0.25, tick);
    }
    $.Schedule(0.25, tick);
}());
