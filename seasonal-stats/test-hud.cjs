"use strict";
const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm"), path = require("node:path");

/* ---------- in-match HUD: team average rank panel ---------- */
function makePanel(id, opts = {}) {
    const panel = {
        id, paneltype: opts.paneltype || "Panel", text: opts.text || "", visible: opts.visible !== false,
        accountid: opts.accountid, children: [], classes: new Set(), parent: null, image: "",
        IsValid() { return true; },
        BHasClass(name) { return this.classes.has(name); },
        GetParent() { return this.parent; },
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

const hud = makePanel("Hud", { paneltype: "CitadelHud", visible: true });
const topBar = hud.add(makePanel("TopBar", { paneltype: "CitadelHudTopBar" }));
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

const panelRoot = topBar.add(makePanel("SeasonalStatsTeamRank", { visible: false }));
for (const side of ["Friendly", "Enemy"]) {
    panelRoot.add(makePanel("SeasonalStatsTeamRank" + side + "Label", { visible: true }));
    panelRoot.add(makePanel("SeasonalStatsTeamRank" + side + "Image", { visible: false }));
    panelRoot.add(makePanel("SeasonalStatsTeamRank" + side + "Name", { visible: true, text: "—" }));
    panelRoot.add(makePanel("SeasonalStatsTeamRank" + side + "Points", { visible: true }));
}
const bridge = panelRoot.add(makePanel("SeasonalStatsRankBridge"));
const urls = [];
bridge.SetURL = (url) => { urls.push(url); };

const scheduled = [], titles = new Map();
let now = 1797345000000;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "source/panorama/scripts/seasonal_stats_hud.js"), "utf8"), {
    $: {
        GetContextPanel: () => topBar,
        Schedule: (delay, cb) => scheduled.push({ delay, cb }),
        RegisterEventHandler: (event, target, cb) => { if (event === "HTMLTitle") { titles.set(target, cb); } }
    },
    Date: { now: () => now }, Math, JSON, encodeURIComponent, decodeURIComponent, isFinite
});
function run(delay) {
    const pending = scheduled.filter((item) => item.delay === delay);
    scheduled.splice(0, scheduled.length, ...scheduled.filter((item) => item.delay !== delay));
    pending.forEach((item) => item.cb());
    return pending.length;
}
function tick() { assert.ok(run(0.25), "HUD tick is always scheduled"); }
function find(id) { return panelRoot.FindChildTraverse(id); }
function emit(payload) { titles.get(bridge)(bridge, "DLSWR2:" + JSON.stringify(payload)); }
function requestOf(url) { return new URL(url).searchParams.get("request"); }
const XP = [1000, 1000, 1000, 1000, 1000, 1500];
function teamRank(request, rows, xp = XP) {
    return { kind: "teamrank", request, season: { name: "Beta Season 2", key: "season_2:2", start: 1793908800, end: 1804802400, xp },
        players: rows };
}

// 1. Roster is captured from the pregame ranked summary; 6v6 unique accounts trigger one bridge request.
setTeam(team1, [101, 102, 103, 104, 105, 106], 0);
setTeam(team2, [201, 202, 203, 204, 205, 206], -1);
tick();
assert.equal(urls.length, 1, "one team-rank lookup per roster");
const firstUrl = new URL(urls[0]);
assert.equal(firstUrl.searchParams.get("mode"), "teamrank");
assert.equal(firstUrl.searchParams.get("v"), "100");
assert.equal(firstUrl.searchParams.get("protocol"), "2");
assert.equal(firstUrl.searchParams.get("account"), null, "team rank lookup has no single account");
assert.equal(firstUrl.searchParams.get("accounts"), "101,102,103,104,105,106,201,202,203,204,205,206");
assert.equal(find("SeasonalStatsTeamRank").visible, false, "panel stays hidden until ranks arrive");
const firstRequest = requestOf(urls[0]);

// Partial rosters and duplicates are ignored.
setTeam(team1, [101, 102, 103, 104, 105, 106], 0);
setTeam(team2, [201, 202, 203, 204, 205], -1);
tick();
assert.equal(urls.length, 1, "an incomplete 6v6 roster is not fetched");
setTeam(team2, [201, 202, 203, 204, 205, 206], -1);

// 2. Payload: two ranked players on team1, all six on team2. Averages map through season XP thresholds.
emit({ kind: "loading", stage: "teamrank", request: firstRequest });
assert.equal(find("SeasonalStatsTeamRank").visible, false);
emit(teamRank(firstRequest, [
    { id: 101, badge: 74, points: 42025 },
    { id: 102, badge: 41, points: 19500 },
    { id: 201, badge: 42, points: 20850 }, { id: 202, badge: 42, points: 20850 }, { id: 203, badge: 42, points: 20850 },
    { id: 204, badge: 42, points: 20850 }, { id: 205, badge: 42, points: 20850 }, { id: 206, badge: 42, points: 20850 }
]));
const rank = find("SeasonalStatsTeamRank");
assert.equal(rank.visible, true, "panel appears once both teams have rank data");
assert.equal(find("SeasonalStatsTeamRankFriendlyLabel").text, "ВАША КОМАНДА");
assert.equal(find("SeasonalStatsTeamRankEnemyLabel").text, "СОПЕРНИК");
assert.equal(find("SeasonalStatsTeamRankFriendlyName").text, "Mystic V", "30763 points maps to tier 5 subrank 5");
assert.equal(find("SeasonalStatsTeamRankFriendlyPoints").text, "30 763 очка");
assert.equal(find("SeasonalStatsTeamRankFriendlyImage").image, "https://api.deadlock-api.com/v1/assets/ranks/5/5/image?format=png");
assert.equal(find("SeasonalStatsTeamRankFriendlyImage").visible, true);
assert.equal(find("SeasonalStatsTeamRankEnemyName").text, "Sentinel II", "20850 points maps to tier 4 subrank 2");
assert.equal(find("SeasonalStatsTeamRankEnemyPoints").text, "20 850 очков");
assert.equal(find("SeasonalStatsTeamRankEnemyImage").image, "https://api.deadlock-api.com/v1/assets/ranks/4/2/image?format=png");

// 3. Cached result means no further requests while the same roster stays on screen.
tick(); tick();
assert.equal(urls.length, 1);

// 4. The panel yields the center spot while the scoreboard (Tab) or pregame takeover is up.
hud.classes.add("wants_scoreboard"); tick();
assert.equal(rank.visible, false, "hidden while the scoreboard shows team kills/AP in the same spot");
hud.classes.delete("wants_scoreboard"); tick();
assert.equal(rank.visible, true);
hud.classes.add("GameStatePreGame"); tick();
assert.equal(rank.visible, false, "hidden during pregame takeovers");
hud.classes.delete("GameStatePreGame"); tick();
assert.equal(rank.visible, true);

// 5. Local player moving to team2 swaps friendly/enemy without changing the roster fetch cache key.
setTeam(team1, [101, 102, 103, 104, 105, 106], -1);
setTeam(team2, [201, 202, 203, 204, 205, 206], 0);
tick();
assert.equal(urls.length, 2, "local team marker belongs to the roster signature");
const swapRequest = requestOf(urls[1]);
assert.equal(rank.visible, false, "temporarily hidden while the swapped roster ranks load");
emit(teamRank(swapRequest, [
    { id: 101, badge: 74, points: 42025 }, { id: 102, badge: 41, points: 19500 },
    { id: 201, badge: 42, points: 20850 }
]));
assert.equal(rank.visible, true);
assert.equal(find("SeasonalStatsTeamRankFriendlyLabel").text, "ВАША КОМАНДА");
assert.equal(find("SeasonalStatsTeamRankFriendlyName").text, "Sentinel II", "team2 is now the friendly side");
assert.equal(find("SeasonalStatsTeamRankEnemyName").text, "Mystic V");
assert.equal(find("SeasonalStatsTeamRankEnemyImage").image, "https://api.deadlock-api.com/v1/assets/ranks/5/5/image?format=png");

// 6. A stale or out-of-order response is ignored.
emit(teamRank(firstRequest, [{ id: 101, badge: 74, points: 99999 }])); tick();
assert.equal(find("SeasonalStatsTeamRankFriendlyName").text, "Sentinel II");
assert.equal(urls.length, 2);

// 7. A new match roster triggers a new lookup and replaces the previous result.
setTeam(team1, [301, 302, 303, 304, 305, 306], 0);
setTeam(team2, [401, 402, 403, 404, 405, 406], -1);
tick();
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
tick();
assert.equal(urls.length, 4);
const fourthRequest = requestOf(urls[3]);
emit(teamRank(fourthRequest, [{ id: 501, badge: 41, points: -5 }]));
assert.equal(rank.visible, false, "negative points are rejected");
tick();
assert.equal(urls.length, 4, "failed payload backs off instead of hammering the bridge");
now += 15001; tick();
assert.equal(urls.length, 5, "a new attempt starts after the backoff");
const fifthRequest = requestOf(urls[4]);

// 9. An error event (e.g. outdated bridge) also backs off, then retries.
emit({ kind: "error", code: "bridge", account: "", request: fifthRequest });
assert.equal(rank.visible, false);
tick();
assert.equal(urls.length, 5);
now += 15001; tick();
assert.equal(urls.length, 6);
const sixthRequest = requestOf(urls[5]);

// 10. The 20 second watchdog clears a hung request and schedules another attempt.
run(20);
assert.equal(urls.length, 6);
tick();
assert.equal(urls.length, 6, "timeout backs off");
now += 30001; tick();
assert.equal(urls.length, 7);
const seventhRequest = requestOf(urls[6]);
emit(teamRank(seventhRequest, [{ id: 501, badge: 41, points: 19500 }, { id: 601, badge: 42, points: 20850 }]));
assert.equal(rank.visible, true);
assert.equal(find("SeasonalStatsTeamRankFriendlyName").text, "Sentinel I");
assert.equal(find("SeasonalStatsTeamRankEnemyName").text, "Sentinel II");

// 11. The five-minute cache expires and refreshes in place while the old numbers stay visible.
now += 300001; tick();
assert.equal(urls.length, 8, "expired cache starts a refresh");
assert.equal(rank.visible, true, "stale data stays visible while refreshing");
emit(teamRank(requestOf(urls[7]), [{ id: 501, badge: 81, points: 42200 }, { id: 601, badge: 81, points: 42200 }]));
assert.equal(find("SeasonalStatsTeamRankFriendlyName").text, "Emissary IV", "42200 points maps to tier 7 subrank 4");
assert.equal(find("SeasonalStatsTeamRankFriendlyPoints").text, "42 200 очков");

// 12. Missing rank data hides the panel instead of showing a fake average.
now += 300001; tick();
emit(teamRank(requestOf(urls[8]), []));
assert.equal(rank.visible, false, "no ranked players means no panel");
console.log("PASS HUD team rank panel: roster capture, 6v6 validation, averages/rank mapping, local-team swap, cache, backoff, watchdog.");
