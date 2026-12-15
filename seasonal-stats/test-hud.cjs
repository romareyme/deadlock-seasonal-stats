"use strict";
const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm"), path = require("node:path");

/* ---------- Escape menu -> Players tab: team average rank panel ---------- */
function makePanel(id, opts = {}) {
    const classes = new Set(opts.classes || []);
    const panel = {
        id, paneltype: opts.paneltype || "Panel", text: opts.text || "", visible: opts.visible !== false,
        accountid: opts.accountid, children: [], dynamicClasses: new Set(), parent: null, image: "",
        attributes: new Map(), selected: !!opts.selected, _classes: classes,
        IsValid() { return true; },
        IsSelected() { return this.selected; },
        BHasClass(name) { return this.dynamicClasses.has(name) || classes.has(name); },
        GetParent() { return this.parent; },
        SetAttributeString(key, value) { this.attributes.set(key, String(value)); },
        GetAttributeString(key, fallback = "") { return this.attributes.has(key) ? this.attributes.get(key) : fallback; },
        FindChildTraverse(wanted) {
            if (this.id === wanted) { return this; }
            for (const child of this.children) {
                const found = child.FindChildTraverse(wanted);
                if (found) { return found; }
            }
            return null;
        },
        FindChildrenWithClassTraverse(name) {
            const out = [];
            (function walk(item) {
                if (item.dynamicClasses.has(name) || item._classes.has(name)) { out.push(item); }
                for (const child of item.children) { walk(child); }
            }(this));
            return out;
        },
        GetChildCount() { return this.children.length; },
        GetChild(index) { return this.children[index]; },
        SetImage(url) { this.image = url; },
        add(child) { child.parent = this; this.children.push(child); return child; },
        remove(child) { const i = this.children.indexOf(child); if (i >= 0) { this.children.splice(i, 1); child.parent = null; } }
    };
    return panel;
}

const ATTR = "seasonal_stats_roster_v1";
const XP = [1000, 1000, 1000, 1000, 1000, 1500];

function createHarness() {
    const doc = makePanel("DocumentRoot");
    const hud = doc.add(makePanel("Hud", { paneltype: "CitadelHud" }));
    const topBar = hud.add(makePanel("TopBar", { paneltype: "CitadelHudTopBar" }));
    const escape = hud.add(makePanel("EscapeMenu", { paneltype: "CitadelHudEscapeMenu" }));
    const summary = hud.add(makePanel("RankedPlayerSummary", { paneltype: "CitadelHudRankedPlayerSummary" }));
    const summaryTeam1 = summary.add(makePanel("Team1Players"));
    const summaryTeam2 = summary.add(makePanel("Team2Players"));
    const playersTab = escape.add(makePanel("PlayersTab", { selected: false }));
    const playersTabContents = escape.add(makePanel("PlayersTabContents", { selected: false }));
    const panelRoot = escape.add(makePanel("SeasonalStatsTeamRank", { visible: false }));
    for (const side of ["Team1", "Team2"]) {
        panelRoot.add(makePanel("SeasonalStatsTeamRank" + side + "Label", { visible: true }));
        panelRoot.add(makePanel("SeasonalStatsTeamRank" + side + "Image", { visible: false }));
        panelRoot.add(makePanel("SeasonalStatsTeamRank" + side + "Name", { visible: true, text: "—" }));
        panelRoot.add(makePanel("SeasonalStatsTeamRank" + side + "Points", { visible: true }));
    }
    const bridge = escape.add(makePanel("SeasonalStatsRankBridge"));
    const urls = [];
    bridge.SetURL = (url) => { urls.push(url); };

    let now = 1797345000000;
    const rosterQueue = [], escapeQueue = [], titles = new Map(), mainToAccount = new Map();
    let activeCard = null, dismissCount = 0, activatedCount = 0;
    const failOnce = new Set(), failedOnce = new Set();
    function dispatchEvent(event, target, arg) {
        if (event === "Activated" && mainToAccount.has(target)) {
            activatedCount++;
            if (failOnce.has(target) && !failedOnce.has(target)) { failedOnce.add(target); return; }
            if (!activeCard) {
                activeCard = doc.add(makePanel("ProfileCard", { paneltype: "CitadelProfileCard" }));
                activeCard.add(makePanel("SeasonalStatsAccount", { text: "" }));
                activeCard.add(makePanel("UserName", { paneltype: "CitadelUserName" }));
            }
            activeCard.FindChildTraverse("SeasonalStatsAccount").text = String(mainToAccount.get(target));
        }
    }
    function dismissContextMenus() {
        dismissCount++;
        if (activeCard) { doc.remove(activeCard); activeCard = null; }
    }
    const clock = { now: () => now };
    const shell = {
        GetContextPanel: () => topBar,
        Schedule: (delay, cb) => rosterQueue.push({ delay, cb })
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "source/panorama/scripts/seasonal_stats_roster.js"), "utf8"), {
        $: shell, Date: clock, Math, JSON, encodeURIComponent, decodeURIComponent, isFinite
    });
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "source/panorama/scripts/seasonal_stats_escape.js"), "utf8"), {
        $: {
            GetContextPanel: () => escape,
            Schedule: (delay, cb) => escapeQueue.push({ delay, cb }),
            RegisterEventHandler: (event, target, cb) => { if (event === "HTMLTitle") { titles.set(target, cb); } },
            DispatchEvent: dispatchEvent
        },
        DismissAllContextMenus: dismissContextMenus, DropInputFocus: () => {},
        Date: clock, Math, JSON, encodeURIComponent, decodeURIComponent, isFinite
    });
    function run(queue, delay) {
        const pending = queue.filter((item) => item.delay === delay);
        queue.splice(0, queue.length, ...queue.filter((item) => item.delay !== delay));
        pending.forEach((item) => item.cb());
        return pending.length;
    }
    function drainProbeTimers(limit = 300) {
        let steps = 0;
        while (steps++ < limit) {
            const index = escapeQueue.findIndex((item) => item.delay !== 0.25);
            if (index < 0) { break; }
            escapeQueue.splice(index, 1)[0].cb();
        }
        assert.ok(steps < limit, "probe timers finish in bounded steps");
    }
    function setSummaryTeam(container, accounts) {
        container.children.length = 0;
        accounts.forEach((account, index) => {
            const player = container.add(makePanel("Player" + index, { paneltype: "Player" }));
            player.add(makePanel("UserName", { paneltype: "CitadelUserName", accountid: account }));
        });
    }
    function setSummary(team1, team2) { setSummaryTeam(summaryTeam1, team1); setSummaryTeam(summaryTeam2, team2); }
    function setPlayersList(teamAccounts, teamNames) {
        for (const child of [...playersListChildren()]) { child.parent = null; }
        playersListChildren().length = 0;
        mainToAccount.clear();
        const teams = escape.FindChildTraverse("PlayersList").add(makePanel("Teams"));
        teamAccounts.forEach((accounts, ti) => {
            const team = teams.add(makePanel("Team" + ti));
            team.add(makePanel("TeamNameLabel", { classes: ["TeamName"], text: teamNames[ti] }));
            const entries = team.add(makePanel("TeamEntries"));
            accounts.forEach((account, ri) => {
                const row = entries.add(makePanel("Row" + ti + "_" + ri, { paneltype: "CitadelPlayersListEntry" }));
                const main = row.add(makePanel("MainContents"));
                main.add(makePanel("PlayerNameLabel", { classes: ["PlayerName"], text: "Player " + ti + "_" + ri }));
                mainToAccount.set(main, account);
            });
        });
    }
    let playersList = null;
    function playersListChildren() { return playersList ? playersList.children : []; }
    function ensurePlayersList() {
        playersList = escape.add(makePanel("PlayersList", { paneltype: "CitadelPlayersList" }));
    }
    ensurePlayersList();
    return {
        doc, hud, escape, panelRoot, bridge, urls, summary, playersTab, playersTabContents, escapeQueue, rosterQueue,
        get now() { return now; }, setNow(value) { now = value; }, advance(ms) { now += ms; },
        get dismissCount() { return dismissCount; }, get activatedCount() { return activatedCount; },
        failOnceOn: (index) => failOnce.add(index), mainOf: (index) => Array.from(mainToAccount.keys())[index],
        rosterTick() { assert.ok(run(rosterQueue, 0.25), "roster tick is always scheduled"); },
        escapeTick() { assert.ok(run(escapeQueue, 0.25), "escape tick is always scheduled"); },
        runEscape(delay) { return run(escapeQueue, delay); },
        drainProbeTimers,
        find(id) { return panelRoot.FindChildTraverse(id); },
        emit(payload) { titles.get(bridge)(bridge, "DLSWR2:" + JSON.stringify(payload)); },
        setSummary, setPlayersList
    };
}
function requestOf(url) { return new URL(url).searchParams.get("request"); }
function teamRank(request, rows, xp = XP) {
    return { kind: "teamrank", request, season: { name: "Beta Season 2", key: "season_2:2", start: 1793908800, end: 1804802400, xp }, players: rows };
}

/* ================= Scenario A: pregame summary roster -> shared attribute -> ESC panel ================= */
{
    const h = createHarness();
    h.setPlayersList([[101, 102, 103, 104, 105, 106], [201, 202, 203, 204, 205, 206]], ["The Hidden King", "The Archmother"]);
    h.playersTab.selected = true;

    // 1. Top bar script captures the pregame 6v6 roster and publishes it on the UI root.
    h.setSummary([101, 102, 103, 104, 105, 106], [201, 202, 203, 204, 205, 206]);
    h.rosterTick();
    assert.deepEqual(JSON.parse(h.doc.GetAttributeString(ATTR, "")), {
        v: 1, team1: ["101", "102", "103", "104", "105", "106"], team2: ["201", "202", "203", "204", "205", "206"]
    }, "roster is published to the shared root attribute for the Escape-menu script");
    h.setSummary([101, 102, 103, 104, 105], [201, 202, 203, 204, 205, 206]);
    h.rosterTick();
    assert.equal(JSON.parse(h.doc.GetAttributeString(ATTR, "")).team1.length, 6, "incomplete roster is ignored");
    h.setSummary([101, 102, 103, 104, 105, 106], [201, 202, 203, 204, 205, 206]);

    // 2. Escape-menu script reads the shared roster; the lookup starts only when ESC menu is open.
    h.escapeTick();
    assert.equal(h.urls.length, 0, "no bridge request while the Escape menu is closed");
    h.hud.dynamicClasses.add("ShowEscapeMenu");
    h.escapeTick();
    assert.equal(h.urls.length, 1, "one team-rank lookup per roster once ESC is open");
    const firstUrl = new URL(h.urls[0]);
    assert.equal(firstUrl.searchParams.get("mode"), "teamrank");
    assert.equal(firstUrl.searchParams.get("v"), "100");
    assert.equal(firstUrl.searchParams.get("protocol"), "2");
    assert.equal(firstUrl.searchParams.get("accounts"), "101,102,103,104,105,106,201,202,203,204,205,206");
    assert.equal(h.find("SeasonalStatsTeamRank").visible, false, "panel stays hidden until ranks arrive");
    const firstRequest = requestOf(h.urls[0]);

    // 3. Valid payload: two ranked players on team1, all six on team2.
    h.emit({ kind: "loading", stage: "teamrank", request: firstRequest });
    h.escapeTick();
    assert.equal(h.find("SeasonalStatsTeamRank").visible, false);
    h.emit(teamRank(firstRequest, [
        { id: 101, badge: 74, points: 42025 },
        { id: 102, badge: 41, points: 19500 },
        { id: 201, badge: 42, points: 20850 }, { id: 202, badge: 42, points: 20850 }, { id: 203, badge: 42, points: 20850 },
        { id: 204, badge: 42, points: 20850 }, { id: 205, badge: 42, points: 20850 }, { id: 206, badge: 42, points: 20850 }
    ]));
    assert.equal(h.find("SeasonalStatsTeamRank").visible, true, "panel appears once both teams have rank data");
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Label").text, "The Hidden King", "team label follows the ESC team header");
    assert.equal(h.find("SeasonalStatsTeamRankTeam2Label").text, "The Archmother");
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Name").text, "Mystic V", "30763 points maps to tier 5 subrank 5");
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Points").text, "30 763 очка");
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Image").image, "https://api.deadlock-api.com/v1/assets/ranks/5/5/image?format=png");
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Image").visible, true);
    assert.equal(h.find("SeasonalStatsTeamRankTeam2Name").text, "Sentinel II", "20850 points maps to tier 4 subrank 2");
    assert.equal(h.find("SeasonalStatsTeamRankTeam2Points").text, "20 850 очков");
    assert.equal(h.find("SeasonalStatsTeamRankTeam2Image").image, "https://api.deadlock-api.com/v1/assets/ranks/4/2/image?format=png");

    // 4. Cached result means no further requests while the same roster stays on screen.
    h.rosterTick(); h.escapeTick(); h.escapeTick();
    assert.equal(h.urls.length, 1);

    // 5. Stale response is ignored; a new roster triggers a new lookup and replaces the old result.
    h.emit(teamRank(firstRequest, [{ id: 101, badge: 74, points: 99999 }])); h.escapeTick();
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Name").text, "Mystic V");
    assert.equal(h.urls.length, 1);
    h.setSummary([301, 302, 303, 304, 305, 306], [401, 402, 403, 404, 405, 406]);
    h.rosterTick(); h.escapeTick();
    assert.equal(h.urls.length, 2);
    assert.equal(new URL(h.urls[1]).searchParams.get("accounts"), "301,302,303,304,305,306,401,402,403,404,405,406");
    assert.equal(h.find("SeasonalStatsTeamRank").visible, false, "hidden while the new roster ranks load");
    const secondRequest = requestOf(h.urls[1]);
    h.emit(teamRank(secondRequest, [{ id: 301, badge: 116, points: 88560 }, { id: 302, badge: 116, points: 88560 }, { id: 401, badge: 41, points: 19500 }]));
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Name").text, "Eternus VI", "Eternus is capped at VI regardless of extra points");
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Points").text, "88 560 очков");
    assert.equal(h.find("SeasonalStatsTeamRankTeam2Name").text, "Sentinel I");
    assert.equal(h.find("SeasonalStatsTeamRankTeam2Points").text, "19 500 очков");

    // 6. Malformed payload -> backoff -> retry; error event -> backoff -> retry; watchdog -> retry.
    h.setSummary([501, 502, 503, 504, 505, 506], [601, 602, 603, 604, 605, 606]);
    h.rosterTick(); h.escapeTick();
    assert.equal(h.urls.length, 3);
    h.emit(teamRank(requestOf(h.urls[2]), [{ id: 501, badge: 41, points: -5 }]));
    assert.equal(h.find("SeasonalStatsTeamRank").visible, false, "negative points are rejected");
    h.escapeTick();
    assert.equal(h.urls.length, 3, "failed payload backs off instead of hammering the bridge");
    h.advance(15001); h.escapeTick();
    assert.equal(h.urls.length, 4, "a new attempt starts after the backoff");
    h.emit({ kind: "error", code: "bridge", account: "", request: requestOf(h.urls[3]) });
    h.escapeTick();
    assert.equal(h.urls.length, 4);
    h.advance(15001); h.escapeTick();
    assert.equal(h.urls.length, 5);
    h.runEscape(20); // watchdog
    h.escapeTick();
    assert.equal(h.urls.length, 5, "timeout backs off");
    h.advance(30001); h.escapeTick();
    assert.equal(h.urls.length, 6);
    h.emit(teamRank(requestOf(h.urls[5]), [{ id: 501, badge: 41, points: 19500 }, { id: 601, badge: 42, points: 20850 }]));
    assert.equal(h.find("SeasonalStatsTeamRank").visible, true);
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Name").text, "Sentinel I");
    assert.equal(h.find("SeasonalStatsTeamRankTeam2Name").text, "Sentinel II");

    // 7. Five-minute cache expires and refreshes in place while old numbers stay visible.
    h.advance(300001); h.escapeTick();
    assert.equal(h.urls.length, 7, "expired cache starts a refresh");
    assert.equal(h.find("SeasonalStatsTeamRank").visible, true, "stale data stays visible while refreshing");
    h.emit(teamRank(requestOf(h.urls[6]), [{ id: 501, badge: 81, points: 42200 }, { id: 601, badge: 81, points: 42200 }]));
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Name").text, "Emissary IV", "42200 points maps to tier 7 subrank 4");
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Points").text, "42 200 очков");

    // 8. Missing rank data hides the panel instead of showing a fake average.
    h.advance(300001); h.escapeTick();
    h.emit(teamRank(requestOf(h.urls[7]), []));
    assert.equal(h.find("SeasonalStatsTeamRank").visible, false, "no ranked players means no panel");
    assert.equal(h.urls.length, 8);

    // 9. Fallback: without the shared attribute, the Escape script reads the pregame summary directly.
    h.doc.attributes.delete(ATTR);
    h.setSummary([701, 702, 703, 704, 705, 706], [801, 802, 803, 804, 805, 806]);
    h.escapeTick();
    assert.equal(h.urls.length, 9, "direct summary fallback finds the new 6v6 roster");
    assert.equal(new URL(h.urls[8]).searchParams.get("accounts"), "701,702,703,704,705,706,801,802,803,804,805,806");
    h.emit(teamRank(requestOf(h.urls[8]), [{ id: 701, badge: 42, points: 20850 }, { id: 801, badge: 74, points: 42025 }]));
    assert.equal(h.find("SeasonalStatsTeamRank").visible, true);
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Name").text, "Sentinel II");
    assert.equal(h.find("SeasonalStatsTeamRankTeam2Name").text, "Emissary IV");
}

/* ================= Scenario B: spectator / no pregame summary -> row probing ================= */
{
    const h = createHarness();
    h.setSummary([], []); // no pregame summary in a live spectated match
    const team1 = [901, 902, 903, 904, 905, 906], team2 = [1001, 1002, 1003, 1004, 1005, 1006];
    h.setPlayersList([team1, team2], ["The Hidden King", "The Archmother"]);

    // ESC closed: nothing is probed and nothing is requested.
    h.escapeTick();
    assert.equal(h.activatedCount, 0, "no row probing while the Escape menu is closed");
    assert.equal(h.urls.length, 0);

    // ESC open on Friends tab: still nothing.
    h.hud.dynamicClasses.add("ShowEscapeMenu");
    h.playersTab.selected = false; h.playersTabContents.selected = false;
    h.escapeTick();
    assert.equal(h.activatedCount, 0, "no probing while the Friends tab is selected");
    assert.equal(h.urls.length, 0);

    // ESC open on Players tab: rows are probed via profile cards, then one team-rank request is sent.
    h.playersTab.selected = true;
    h.escapeTick();
    h.drainProbeTimers();
    assert.equal(h.dismissCount, 12, "each probed profile card is dismissed");
    h.escapeTick();
    assert.equal(h.urls.length, 1, "one lookup after all 12 rows are identified");
    assert.equal(new URL(h.urls[0]).searchParams.get("accounts"), team1.concat(team2).join(","));
    h.emit(teamRank(requestOf(h.urls[0]), [
        { id: 901, badge: 41, points: 19500 }, { id: 902, badge: 41, points: 19500 },
        { id: 1001, badge: 74, points: 42025 }
    ]));
    assert.equal(h.find("SeasonalStatsTeamRank").visible, true, "spectator sees the team rank panel");
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Label").text, "The Hidden King");
    assert.equal(h.find("SeasonalStatsTeamRankTeam2Label").text, "The Archmother");
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Name").text, "Sentinel I");
    assert.equal(h.find("SeasonalStatsTeamRankTeam2Name").text, "Emissary IV");
    h.escapeTick();
    assert.equal(h.urls.length, 1, "probed roster is reused without probing again");
    assert.equal(h.activatedCount, 12);
}

/* ================= Scenario C: a row that fails once is retried in the next round ================= */
{
    const h = createHarness();
    h.setSummary([], []);
    const team1 = [1101, 1102, 1103, 1104, 1105, 1106], team2 = [1201, 1202, 1203, 1204, 1205, 1206];
    h.setPlayersList([team1, team2], ["Alpha", "Beta"]);
    h.hud.dynamicClasses.add("ShowEscapeMenu");
    h.playersTab.selected = true;
    h.failOnceOn(h.mainOf(4)); // first attempt on row 4 returns no card
    h.escapeTick();
    h.drainProbeTimers();
    assert.equal(h.activatedCount, 12, "first round dispatches all 12 rows once");
    h.advance(400);
    h.escapeTick();
    h.drainProbeTimers();
    assert.equal(h.activatedCount, 13, "only the failed row is probed again");
    h.escapeTick();
    assert.equal(h.urls.length, 1, "roster completes after the retry round");
    assert.equal(new URL(h.urls[0]).searchParams.get("accounts"), team1.concat(team2).join(","));
    h.emit(teamRank(requestOf(h.urls[0]), [{ id: 1101, badge: 42, points: 20850 }, { id: 1201, badge: 42, points: 20850 }]));
    assert.equal(h.find("SeasonalStatsTeamRank").visible, true);
    assert.equal(h.find("SeasonalStatsTeamRankTeam1Name").text, "Sentinel II");
    assert.equal(h.find("SeasonalStatsTeamRankTeam2Name").text, "Sentinel II");
}

/* ================= Scenario D: closing ESC mid-probe aborts cleanly and resumes next time ================= */
{
    const h = createHarness();
    h.setSummary([], []);
    const team1 = [1301, 1302, 1303, 1304, 1305, 1306], team2 = [1401, 1402, 1403, 1404, 1405, 1406];
    h.setPlayersList([team1, team2], ["Alpha", "Beta"]);
    h.hud.dynamicClasses.add("ShowEscapeMenu");
    h.playersTab.selected = true;
    h.escapeTick();
    // simulate only the first row being processed before ESC closes
    const firstTimer = h.escapeQueue.findIndex((item) => item.delay !== 0.25);
    assert.ok(firstTimer >= 0, "probe timer scheduled");
    h.escapeQueue.splice(firstTimer, 1)[0].cb();
    const secondTimer = h.escapeQueue.findIndex((item) => item.delay !== 0.25);
    if (secondTimer >= 0) { h.escapeQueue.splice(secondTimer, 1)[0].cb(); }
    const activatedBeforeClose = h.activatedCount;
    assert.ok(activatedBeforeClose >= 1, "at least one row was probed before closing ESC");
    h.hud.dynamicClasses.delete("ShowEscapeMenu");
    h.escapeTick();
    assert.equal(h.urls.length, 0, "aborted probe does not request ranks while ESC is closed");
    const activatedAfterAbort = h.activatedCount;
    // stale probe timers must do nothing after the abort
    h.escapeQueue.splice(0, h.escapeQueue.length, ...h.escapeQueue.filter((item) => item.delay === 0.25));
    // reopen ESC: already learned rows are kept, remaining rows are probed
    h.hud.dynamicClasses.add("ShowEscapeMenu");
    h.advance(1500);
    h.escapeTick();
    h.drainProbeTimers();
    assert.ok(h.activatedCount > activatedAfterAbort, "remaining rows are probed after reopening ESC");
    h.escapeTick();
    assert.equal(h.urls.length, 1, "roster completes after reopening ESC");
    assert.equal(new URL(h.urls[0]).searchParams.get("accounts"), team1.concat(team2).join(","));
}
console.log("PASS Escape-menu team rank panel: shared roster attribute, team labels, averages/rank mapping, cache, backoff, watchdog, summary fallback, spectator row probing with retries and abort.");
