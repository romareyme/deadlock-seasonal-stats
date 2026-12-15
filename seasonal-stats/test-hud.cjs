"use strict";
const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm"), path = require("node:path");

/* ---------- Escape menu -> Players tab: team average rank panel ---------- */
function makePanel(id, opts = {}) {
    const panel = {
        id, paneltype: opts.paneltype || "Panel", text: opts.text || "", visible: opts.visible !== false,
        accountid: opts.accountid, children: [], classes: new Set(), parent: null, image: "", attributes: new Map(),
        IsValid() { return true; },
        BHasClass(name) { return this.classes.has(name); },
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
        GetChildCount() { return this.children.length; },
        GetChild(index) { return this.children[index]; },
        SetImage(url) { this.image = url; },
        add(child) { child.parent = this; this.children.push(child); return child; }
    };
    return panel;
}

const doc = makePanel("DocumentRoot");
const hud = doc.add(makePanel("Hud", { paneltype: "CitadelHud" }));
const topBar = hud.add(makePanel("TopBar", { paneltype: "CitadelHudTopBar" }));
const escape = hud.add(makePanel("EscapeMenu", { paneltype: "CitadelHudEscapeMenu" }));
const summary = hud.add(makePanel("RankedPlayerSummary", { paneltype: "CitadelHudRankedPlayerSummary" }));
const team1 = summary.add(makePanel("Team1Players"));
const team2 = summary.add(makePanel("Team2Players"));
function setTeam(container, accounts, localIndex) {
    container.children.length = 0;
    accounts.forEach((account, index) => {
        const player = container.add(makePanel("Player" + index, { paneltype: "Player" }));
        if (index === localIndex) { player.classes.add("IsLocalPlayer"); }
        player.add(makePanel("UserName", { paneltype: "CitadelUserName", accountid: account }));
        player.add(makePanel("AvatarImage", { paneltype: "CitadelAvatarImage" }));
    });
}

const panelRoot = escape.add(makePanel("SeasonalStatsTeamRank", { visible: false }));
for (const side of ["Friendly", "Enemy"]) {
    panelRoot.add(makePanel("SeasonalStatsTeamRank" + side + "Label", { visible: true }));
    panelRoot.add(makePanel("SeasonalStatsTeamRank" + side + "Image", { visible: false }));
    panelRoot.add(makePanel("SeasonalStatsTeamRank" + side + "Name", { visible: true, text: "—" }));
    panelRoot.add(makePanel("SeasonalStatsTeamRank" + side + "Points", { visible: true }));
}
const bridge = escape.add(makePanel("SeasonalStatsRankBridge"));
const urls = [];
bridge.SetURL = (url) => { urls.push(url); };

let now = 1797345000000;
const rosterScheduled = [], escapeScheduled = [], titles = new Map();
const clock = { now: () => now };
function loadScript(name, contextPanel, scheduled, extra = {}) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "source/panorama/scripts", name), "utf8"), {
        $: Object.assign({
            GetContextPanel: () => contextPanel,
            Schedule: (delay, cb) => scheduled.push({ delay, cb })
        }, extra),
        Date: clock, Math, JSON, encodeURIComponent, decodeURIComponent, isFinite
    });
}
loadScript("seasonal_stats_roster.js", topBar, rosterScheduled);
loadScript("seasonal_stats_escape.js", escape, escapeScheduled, {
    RegisterEventHandler: (event, target, cb) => { if (event === "HTMLTitle") { titles.set(target, cb); } }
});
function run(queue, delay) {
    const pending = queue.filter((item) => item.delay === delay);
    queue.splice(0, queue.length, ...queue.filter((item) => item.delay !== delay));
    pending.forEach((item) => item.cb());
    return pending.length;
}
function rosterTick() { assert.ok(run(rosterScheduled, 0.25), "roster tick is always scheduled"); }
function escapeTick() { assert.ok(run(escapeScheduled, 0.25), "escape tick is always scheduled"); }
function find(id) { return panelRoot.FindChildTraverse(id); }
function emit(payload) { titles.get(bridge)(bridge, "DLSWR2:" + JSON.stringify(payload)); }
function requestOf(url) { return new URL(url).searchParams.get("request"); }
const ATTR = "seasonal_stats_roster_v1";
const XP = [1000, 1000, 1000, 1000, 1000, 1500];
function teamRank(request, rows, xp = XP) {
    return { kind: "teamrank", request, season: { name: "Beta Season 2", key: "season_2:2", start: 1793908800, end: 1804802400, xp },
        players: rows };
}

// 1. Top bar script captures the pregame 6v6 roster and publishes it on the UI root (no HUD panel).
setTeam(team1, [101, 102, 103, 104, 105, 106], 0);
setTeam(team2, [201, 202, 203, 204, 205, 206], -1);
rosterTick();
assert.deepEqual(JSON.parse(doc.GetAttributeString(ATTR, "")), {
    v: 1, team1: ["101", "102", "103", "104", "105", "106"], team2: ["201", "202", "203", "204", "205", "206"], local: "team1"
}, "roster is published to the shared root attribute for the Escape-menu script");

// Partial rosters and duplicates never overwrite the published roster.
setTeam(team1, [101, 102, 103, 104, 105, 106], 0);
setTeam(team2, [201, 202, 203, 204, 205], -1);
rosterTick();
assert.deepEqual(JSON.parse(doc.GetAttributeString(ATTR, "")).team2.length, 6, "incomplete roster is ignored");
setTeam(team2, [201, 202, 203, 204, 205, 206], -1);

// 2. Escape-menu script reads the shared roster; the lookup starts only when ESC menu is open.
escapeTick();
assert.equal(urls.length, 0, "no bridge request while the Escape menu is closed");
hud.classes.add("ShowEscapeMenu");
escapeTick();
assert.equal(urls.length, 1, "one team-rank lookup per roster once ESC is open");
const firstUrl = new URL(urls[0]);
assert.equal(firstUrl.searchParams.get("mode"), "teamrank");
assert.equal(firstUrl.searchParams.get("v"), "100");
assert.equal(firstUrl.searchParams.get("protocol"), "2");
assert.equal(firstUrl.searchParams.get("account"), null, "team rank lookup has no single account");
assert.equal(firstUrl.searchParams.get("accounts"), "101,102,103,104,105,106,201,202,203,204,205,206");
assert.equal(find("SeasonalStatsTeamRank").visible, false, "panel stays hidden until ranks arrive");
const firstRequest = requestOf(urls[0]);

// 3. Loading and a valid payload with two ranked players on team1 and all six on team2.
emit({ kind: "loading", stage: "teamrank", request: firstRequest });
escapeTick();
assert.equal(find("SeasonalStatsTeamRank").visible, false);
emit(teamRank(firstRequest, [
    { id: 101, badge: 74, points: 42025 },
    { id: 102, badge: 41, points: 19500 },
    { id: 201, badge: 42, points: 20850 }, { id: 202, badge: 42, points: 20850 }, { id: 203, badge: 42, points: 20850 },
    { id: 204, badge: 42, points: 20850 }, { id: 205, badge: 42, points: 20850 }, { id: 206, badge: 42, points: 20850 }
]));
assert.equal(find("SeasonalStatsTeamRank").visible, true, "panel appears once both teams have rank data");
assert.equal(find("SeasonalStatsTeamRankFriendlyLabel").text, "ВАША КОМАНДА");
assert.equal(find("SeasonalStatsTeamRankEnemyLabel").text, "СОПЕРНИК");
assert.equal(find("SeasonalStatsTeamRankFriendlyName").text, "Mystic V", "30763 points maps to tier 5 subrank 5");
assert.equal(find("SeasonalStatsTeamRankFriendlyPoints").text, "30 763 очка");
assert.equal(find("SeasonalStatsTeamRankFriendlyImage").image, "https://api.deadlock-api.com/v1/assets/ranks/5/5/image?format=png");
assert.equal(find("SeasonalStatsTeamRankFriendlyImage").visible, true);
assert.equal(find("SeasonalStatsTeamRankEnemyName").text, "Sentinel II", "20850 points maps to tier 4 subrank 2");
assert.equal(find("SeasonalStatsTeamRankEnemyPoints").text, "20 850 очков");
assert.equal(find("SeasonalStatsTeamRankEnemyImage").image, "https://api.deadlock-api.com/v1/assets/ranks/4/2/image?format=png");

// 4. Cached result means no further requests while the same roster stays on screen.
rosterTick(); escapeTick(); escapeTick();
assert.equal(urls.length, 1);

// 5. Moving the local player to team2 publishes a new shared roster and swaps friendly/enemy.
setTeam(team1, [101, 102, 103, 104, 105, 106], -1);
setTeam(team2, [201, 202, 203, 204, 205, 206], 0);
rosterTick();
assert.equal(JSON.parse(doc.GetAttributeString(ATTR, "")).local, "team2");
escapeTick();
assert.equal(urls.length, 2, "local team marker belongs to the roster signature");
const swapRequest = requestOf(urls[1]);
assert.equal(find("SeasonalStatsTeamRank").visible, false, "temporarily hidden while the swapped roster ranks load");
emit(teamRank(swapRequest, [
    { id: 101, badge: 74, points: 42025 }, { id: 102, badge: 41, points: 19500 },
    { id: 201, badge: 42, points: 20850 }
]));
assert.equal(find("SeasonalStatsTeamRank").visible, true);
assert.equal(find("SeasonalStatsTeamRankFriendlyLabel").text, "ВАША КОМАНДА");
assert.equal(find("SeasonalStatsTeamRankFriendlyName").text, "Sentinel II", "team2 is now the friendly side");
assert.equal(find("SeasonalStatsTeamRankEnemyName").text, "Mystic V");
assert.equal(find("SeasonalStatsTeamRankEnemyImage").image, "https://api.deadlock-api.com/v1/assets/ranks/5/5/image?format=png");

// 6. A stale or out-of-order response is ignored.
emit(teamRank(firstRequest, [{ id: 101, badge: 74, points: 99999 }])); escapeTick();
assert.equal(find("SeasonalStatsTeamRankFriendlyName").text, "Sentinel II");
assert.equal(urls.length, 2);

// 7. A new match roster is published and replaces the previous result.
setTeam(team1, [301, 302, 303, 304, 305, 306], 0);
setTeam(team2, [401, 402, 403, 404, 405, 406], -1);
rosterTick(); escapeTick();
assert.equal(urls.length, 3);
assert.equal(new URL(urls[2]).searchParams.get("accounts"), "301,302,303,304,305,306,401,402,403,404,405,406");
const thirdRequest = requestOf(urls[2]);
emit(teamRank(thirdRequest, [
    { id: 301, badge: 116, points: 88560 }, { id: 302, badge: 116, points: 88560 },
    { id: 401, badge: 41, points: 19500 }
]));
assert.equal(find("SeasonalStatsTeamRankFriendlyName").text, "Eternus VI", "Eternus is capped at VI regardless of extra points");
assert.equal(find("SeasonalStatsTeamRankFriendlyPoints").text, "88 560 очков");
assert.equal(find("SeasonalStatsTeamRankEnemyName").text, "Sentinel I");
assert.equal(find("SeasonalStatsTeamRankEnemyPoints").text, "19 500 очков");

// 8. A malformed payload is rejected, keeps the panel hidden for the new roster, and retries later.
setTeam(team1, [501, 502, 503, 504, 505, 506], 0);
setTeam(team2, [601, 602, 603, 604, 605, 606], -1);
rosterTick(); escapeTick();
assert.equal(urls.length, 4);
const fourthRequest = requestOf(urls[3]);
emit(teamRank(fourthRequest, [{ id: 501, badge: 41, points: -5 }]));
assert.equal(find("SeasonalStatsTeamRank").visible, false, "negative points are rejected");
escapeTick();
assert.equal(urls.length, 4, "failed payload backs off instead of hammering the bridge");
now += 15001; escapeTick();
assert.equal(urls.length, 5, "a new attempt starts after the backoff");
const fifthRequest = requestOf(urls[4]);

// 9. An error event (e.g. outdated bridge) also backs off, then retries.
emit({ kind: "error", code: "bridge", account: "", request: fifthRequest });
assert.equal(find("SeasonalStatsTeamRank").visible, false);
escapeTick();
assert.equal(urls.length, 5);
now += 15001; escapeTick();
assert.equal(urls.length, 6);
const sixthRequest = requestOf(urls[5]);

// 10. The 20 second watchdog clears a hung request and schedules another attempt.
run(escapeScheduled, 20);
assert.equal(urls.length, 6);
escapeTick();
assert.equal(urls.length, 6, "timeout backs off");
now += 30001; escapeTick();
assert.equal(urls.length, 7);
const seventhRequest = requestOf(urls[6]);
emit(teamRank(seventhRequest, [{ id: 501, badge: 41, points: 19500 }, { id: 601, badge: 42, points: 20850 }]));
assert.equal(find("SeasonalStatsTeamRank").visible, true);
assert.equal(find("SeasonalStatsTeamRankFriendlyName").text, "Sentinel I");
assert.equal(find("SeasonalStatsTeamRankEnemyName").text, "Sentinel II");

// 11. The five-minute cache expires and refreshes in place while the old numbers stay visible.
now += 300001; escapeTick();
assert.equal(urls.length, 8, "expired cache starts a refresh");
assert.equal(find("SeasonalStatsTeamRank").visible, true, "stale data stays visible while refreshing");
emit(teamRank(requestOf(urls[7]), [{ id: 501, badge: 81, points: 42200 }, { id: 601, badge: 81, points: 42200 }]));
assert.equal(find("SeasonalStatsTeamRankFriendlyName").text, "Emissary IV", "42200 points maps to tier 7 subrank 4");
assert.equal(find("SeasonalStatsTeamRankFriendlyPoints").text, "42 200 очков");

// 12. Missing rank data hides the panel instead of showing a fake average.
now += 300001; escapeTick();
emit(teamRank(requestOf(urls[8]), []));
assert.equal(find("SeasonalStatsTeamRank").visible, false, "no ranked players means no panel");
assert.equal(urls.length, 9);

// 13. Fallback: without the shared attribute, the Escape script reads the pregame summary directly from the HUD root.
doc.attributes.delete(ATTR);
setTeam(team1, [701, 702, 703, 704, 705, 706], 0);
setTeam(team2, [801, 802, 803, 804, 805, 806], -1);
escapeTick();
assert.equal(urls.length, 10, "direct summary fallback finds the new 6v6 roster");
assert.equal(new URL(urls[9]).searchParams.get("accounts"), "701,702,703,704,705,706,801,802,803,804,805,806");
emit(teamRank(requestOf(urls[9]), [{ id: 701, badge: 42, points: 20850 }, { id: 801, badge: 74, points: 42025 }]));
assert.equal(find("SeasonalStatsTeamRank").visible, true);
assert.equal(find("SeasonalStatsTeamRankFriendlyName").text, "Sentinel II");
assert.equal(find("SeasonalStatsTeamRankEnemyName").text, "Emissary IV");
assert.equal(find("SeasonalStatsTeamRankEnemyPoints").text, "42 025 очков");
console.log("PASS Escape-menu team rank panel: roster publication, 6v6 validation, averages/rank mapping, local-team swap, cache, backoff, watchdog, direct-summary fallback.");
