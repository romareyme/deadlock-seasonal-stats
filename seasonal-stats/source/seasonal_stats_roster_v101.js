(function () {
    "use strict";
    // Captures the 6v6 ranked roster from the pregame summary and publishes it on the UI root
    // so the Escape-menu script can show team averages without any HUD overlay.
    var ROSTER_ATTRIBUTE = "seasonal_stats_roster_v1";
    var root = $.GetContextPanel();
    var summary = null, nextSummaryLook = 0, published = "";
    function valid(panel) { return !!(panel && panel.IsValid && panel.IsValid()); }
    function hasClass(panel, name) {
        try { return !!(valid(panel) && panel.BHasClass && panel.BHasClass(name)); } catch (ignore) { return false; }
    }
    function account(value) {
        value = String(value === undefined || value === null ? "" : value).trim();
        return /^[1-9][0-9]{0,9}$/.test(value) && Number(value) <= 4294967295 ? value : "";
    }
    function hudRoot() {
        var panel = root, depth = 0;
        while (valid(panel) && depth++ < 32) {
            if (panel.paneltype === "CitadelHud") { return panel; }
            try { panel = panel.GetParent && panel.GetParent(); } catch (ignore) { panel = null; }
        }
        return root;
    }
    function documentRoot() {
        var current = root, top = root, depth = 0;
        while (valid(current) && depth++ < 32) {
            top = current;
            var parent = null;
            try { parent = current.GetParent && current.GetParent(); } catch (ignore) { parent = null; }
            if (!valid(parent) || parent === current) { break; }
            current = parent;
        }
        return top;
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
        var local = a.local && !b.local ? "team1" : b.local && !a.local ? "team2" : "";
        return {
            signature: a.ids.join(",") + "|" + b.ids.join(",") + "|" + local,
            payload: { v: 1, team1: a.ids, team2: b.ids, local: local }
        };
    }
    function poll() {
        var hud = hudRoot();
        if (!valid(summary) && Date.now() >= nextSummaryLook) {
            try { summary = hud.FindChildTraverse ? hud.FindChildTraverse("RankedPlayerSummary") : null; } catch (ignore) { summary = null; }
            nextSummaryLook = Date.now() + (published ? 2000 : 250);
        }
        if (!valid(summary)) { return; }
        var roster = readRoster(summary);
        if (!roster || roster.signature === published) { return; }
        var doc = documentRoot();
        if (!valid(doc) || typeof doc.SetAttributeString !== "function") { return; }
        try {
            doc.SetAttributeString(ROSTER_ATTRIBUTE, JSON.stringify(roster.payload));
            published = roster.signature;
        } catch (ignore) {}
    }
    function tick() {
        if (!valid(root)) { return; }
        try { poll(); } catch (ignore) {}
        $.Schedule(0.25, tick);
    }
    $.Schedule(0.25, tick);
}());
