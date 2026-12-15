"use strict";
const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm"), path = require("node:path");
const logic = require("./source/bridge-v100.js")({ test: true });
const seasons = JSON.parse(fs.readFileSync(path.join(__dirname, "reference/seasons-2026-11-07.json"), "utf8"));
const nowSeconds = Date.UTC(2026, 10, 7, 12) / 1000;
const pair = logic.seasonPair(seasons, nowSeconds);
assert.equal(pair.current.name, "Beta Season 2", "season logic is carried over unchanged");

/* ---------- 1. seasonal helpers: form, rank points, subrank thresholds ---------- */
function formMatch(id, time, outcome, extra = {}) {
    return { account_id: 123, match_id: id, start_time: time, game_mode: 1, match_mode: 4,
        ranked_display_badge: 81, ranked_calibration_match: 0, player_match_outcome: outcome, ...extra };
}
const formHistory = [
    formMatch(10, pair.current.start + 10, 2),
    formMatch(11, pair.current.start + 20, 1),
    formMatch(12, pair.current.start + 30, 5),
    formMatch(13, pair.current.start + 40, 1),
    formMatch(14, pair.current.start + 50, 0),
    formMatch(15, pair.current.start + 60, 2, { game_mode: 4 }),
    formMatch(16, pair.current.start + 70, 1, { match_mode: 2 }),
    formMatch(17, pair.current.start - 10, 1),
    formMatch(18, pair.current.end, 1),
    formMatch(19, pair.current.start + 55, 1, { match_id: 9 }),
    formMatch(20, pair.current.start + 30, 1, { match_id: 20 }),
    formMatch(21, pair.current.start + 30, 2, { match_id: 21 }),
    formMatch(22, pair.current.start + 80, 2)
];
assert.deepEqual(logic.seasonForm(formHistory, "123", pair.current), ["L", "W", "W", "L", "W"],
    "newest first, scored ranked matches only, five rows max, ties by match id");
assert.deepEqual(logic.seasonForm(formHistory.slice().reverse(), "123", pair.current), ["L", "W", "W", "L", "W"]);
assert.deepEqual(logic.seasonForm([formMatch(1, pair.current.start, 5)], "123", pair.current), [],
    "unscored and abandoned rows never become form bars");
assert.throws(() => logic.seasonForm({}, "123", pair.current));
assert.throws(() => logic.seasonForm([formMatch(1, pair.current.start, 1, { account_id: 456 })], "123", pair.current));

assert.deepEqual(logic.subRankXp(seasons, pair.current), [1000, 1000, 1000, 1000, 1000, 1500]);
assert.deepEqual(logic.subRankXp(seasons, { start: 1, end: 2 }), [1000, 1000, 1000, 1000, 1000, 1500]);
function rankRow(id, badge, time, flat, extra = {}) {
    return { account_id: id, badge, rank: Math.floor(badge / 10), subrank: badge % 10,
        last_match: time === null ? null : { start_time: time, player_rank_final_flat_progress: flat, ...extra } };
}
const rankRows = [
    rankRow(101, 41, pair.current.start + 10, 19500),
    rankRow(102, 42, pair.current.start + 20, 20850),
    rankRow(103, 0, pair.current.start + 30, 0, { player_rank_initial_calibration_games: 1 }),
    rankRow(104, 81, pair.previous.start + 30, 39000),
    rankRow(105, 41, null, null)
];
assert.deepEqual(logic.teamRankPlayers(rankRows, pair.current, ["101", "102", "103", "104", "105"]), [
    { id: 101, badge: 41, points: 19500 }, { id: 102, badge: 42, points: 20850 }
], "only current-season ranked players are averaged; calibration and old seasons are skipped");
assert.equal(logic.rankPoints(rankRows, "101", pair.current), 19500);
assert.equal(logic.rankPoints(rankRows, "103", pair.current), null, "calibrating players have no rank points yet");
assert.equal(logic.rankPoints(rankRows, "104", pair.current), null, "previous-season rank points are not current");
assert.equal(logic.rankPoints([], "101", pair.current), null);
assert.throws(() => logic.teamRankPlayers([null], pair.current, ["101"]));
assert.throws(() => logic.teamRankPlayers([{ badge: 41, last_match: null }], pair.current, ["101"]));

/* ---------- 2. party list: mate normalization and bounded payload ---------- */
assert.deepEqual(logic.partyMates([], "123"), []);
const mates = logic.partyMates([
    { mate_id: 456, wins: 5, matches_played: 10, matches: [1, 2] },
    { mate_id: 789, wins: 1, matches_played: 10, matches: [3] },
    { mate_id: 321, wins: 9, matches_played: 30, matches: [] }
], "123");
assert.deepEqual(mates.map(m => [m.id, m.matches, m.wins]), [[321, 30, 9], [456, 10, 5], [789, 10, 1]], "matches, then wins, then id");
assert.deepEqual(logic.partyMates([{ mate_id: 123, wins: 4, matches_played: 5 }], "123"), [], "the player is never their own mate");
assert.deepEqual(logic.partyMates([{ mate_id: 0, wins: 4, matches_played: 5 }], "123"), [], "anonymous rows are dropped, not fatal");
for (const rows of [
    [{ mate_id: 456, wins: 6, matches_played: 5 }],
    [{ mate_id: 456, wins: 1, matches_played: 0 }],
    [{ mate_id: 456, wins: -1, matches_played: 5 }],
    [{ mate_id: 456.5, wins: 1, matches_played: 5 }],
    [{ mate_id: 456, wins: 1, matches_played: 5 }, { mate_id: 456, wins: 1, matches_played: 5 }],
    [{ mate_id: 456, wins: 1 }],
    [{ mate_id: 456, wins: 1, matches_played: 5 }, null]
]) { assert.throws(() => logic.partyMates(rows, "123"), Error, JSON.stringify(rows)); }
assert.throws(() => logic.partyMates({}, "123"));

const many = [1, 2, 3, 4, 5].map((n) => ({ id: 400 + n, wins: 10 - n, matches: 20 - n }));
const names = { 401: "Первый", 402: "x".repeat(80) };
const bounded = logic.partyPayload(many, names);
assert.equal(bounded.kind, "party");
assert.equal(bounded.total, 5);
assert.equal(bounded.mates.length, 3, "the payload never carries more than three mates");
assert.deepEqual(bounded.mates.map((m) => m.id), [401, 402, 403]);
assert.equal(bounded.mates[0].name, "Первый");
assert.equal(bounded.mates[1].name.length, 40, "names are clipped");
assert.equal(bounded.mates[2].name, "", "a missing profile yields no name");
assert.equal("check" in bounded, false, "the manual pair search was removed from the payload");

/* ---------- 3. browser protocol: party, seasonal (points) and team rank ---------- */
async function wire({ mode = "party", check = "", accounts = "", fail = "" } = {}) {
    const calls = [], messages = [];
    const document = {};
    Object.defineProperty(document, "title", { set(value) { messages.push(JSON.parse(value.slice(7))); } });
    const mateRows = [
        { mate_id: 302991072, wins: 63, matches_played: 121, matches: [1] },
        { mate_id: 46300492, wins: 45, matches_played: 83, matches: [2] },
        { mate_id: 263710796, wins: 33, matches_played: 65, matches: [3] },
        { mate_id: 1063573680, wins: 19, matches_played: 39, matches: [4] }
    ];
    const historyRows = [
        formMatch(31, pair.current.start + 100, 1),
        formMatch(32, pair.current.start + 110, 2),
        formMatch(33, pair.current.start + 120, 1),
        formMatch(34, pair.previous.start + 100, 2)
    ];
    const rankRowsWire = [
        rankRow(123, 81, pair.current.start + 120, 23850),
        rankRow(302991072, 42, pair.current.start + 120, 20850),
        rankRow(46300492, 0, pair.current.start + 120, 0),
        rankRow(263710796, 74, pair.previous.start + 120, 42025)
    ];
    class XHR {
        open(method, url) { this.url = url; }
        send() {
            calls.push(this.url);
            queueMicrotask(() => {
                this.status = 200;
                if (fail && this.url.includes(fail)) { this.status = 503; this.responseText = "{}"; this.onload(); return; }
                if (this.url.includes("ranked-seasons")) this.responseText = JSON.stringify(seasons);
                else if (this.url.includes("mate-stats")) this.responseText = JSON.stringify(mateRows);
                else if (this.url.includes("players/rank?")) this.responseText = JSON.stringify(rankRowsWire);
                else if (this.url.includes("players/steam")) {
                    this.responseText = JSON.stringify([
                        { account_id: 302991072, personaname: "Oebro" },
                        { account_id: 46300492, personaname: "Second" },
                        { account_id: 263710796, personaname: "Third" }
                    ]);
                } else if (this.url.includes("match-history")) this.responseText = JSON.stringify(historyRows);
                else if (this.url.includes("hero-stats")) this.responseText = JSON.stringify([{ account_id: 123, hero_id: 1, wins: 6, matches_played: 10 }]);
                else this.responseText = "[]";
                this.onload();
            });
        }
    }
    const context = { document, location: { protocol: "https:", hash: "" }, XMLHttpRequest: XHR,
        Date: { now: () => nowSeconds * 1000 }, Promise, Math, JSON, encodeURIComponent, isFinite };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, "source/bridge-v100.js"), "utf8"), context);
    const config = mode === "teamrank" ? { request: "p1", mode, accounts } : { account: "123", request: "p1", mode, check };
    vm.runInContext(`seasonStatsBridgeV5(${JSON.stringify(config)})`, context);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { calls, messages, final: messages.at(-1) };
}
(async () => {
    const party = await wire({ mode: "party" });
    assert.deepEqual(party.messages[0], { kind: "loading", stage: "party", account: "123", request: "p1" });
    assert.equal(party.final.kind, "party");
    assert.equal(party.final.total, 4);
    assert.deepEqual(party.final.mates.map((m) => m.id), [302991072, 46300492, 263710796]);
    assert.equal(party.final.mates[0].name, "Oebro");
    assert.equal("check" in party.final, false, "party mode has no manual pair search anymore");
    assert.equal(party.calls.length, 2, "mate list plus names");
    assert.ok(party.calls[0].endsWith("/v1/players/123/mate-stats?same_party=true"));
    assert.match(party.calls[1], /players\/steam\?account_ids=302991072,46300492,263710796$/);
    assert.ok(!party.calls.some((url) => url.includes("ranked-seasons")), "party mode never loads seasons");

    const noNames = await wire({ mode: "party", fail: "players/steam" });
    assert.equal(noNames.final.kind, "party", "a missing Steam profile does not hide the party list");
    assert.equal(noNames.final.mates[0].name, "");

    const broken = await wire({ mode: "party", fail: "mate-stats" });
    assert.equal(broken.final.kind, "error");
    assert.match(broken.final.code, /HTTP 503/);

    const seasonal = await wire({ mode: "" });
    assert.equal(seasonal.final.kind, "update");
    assert.equal(seasonal.final.done, true);
    assert.deepEqual(seasonal.final.current.form, ["W", "L", "W"]);
    assert.deepEqual(seasonal.final.previous.form, ["L"]);
    assert.equal(seasonal.final.current.rank.badge, 81);
    assert.equal(seasonal.final.current.points, 23850, "current-season rank points come from /v1/players/rank");
    assert.equal(seasonal.final.previous.points, null, "the previous season has no live points endpoint");
    assert.equal(seasonal.calls.length, 5, "seasons, two hero-stat samples, rank points and match history");
    assert.ok(seasonal.calls.some((url) => url.includes("/v1/players/rank?account_ids=123")));
    const noRanks = await wire({ mode: "", fail: "players/rank" });
    assert.equal(noRanks.final.done, true);
    assert.equal(noRanks.final.current.points, null, "a failed rank-points call keeps the seasonal data");
    assert.equal(noRanks.final.current.stats.state, "ok");

    const team = await wire({ mode: "teamrank", accounts: "123,302991072,46300492,263710796" });
    assert.equal(team.final.kind, "teamrank");
    assert.deepEqual(team.final.season.xp, [1000, 1000, 1000, 1000, 1000, 1500]);
    assert.deepEqual(team.final.players, [
        { id: 123, badge: 81, points: 23850 },
        { id: 302991072, badge: 42, points: 20850 }
    ], "calibration and previous-season rows are excluded from the team average source");
    assert.equal(team.calls.length, 2);
    assert.ok(team.calls[1].endsWith("/v1/players/rank?account_ids=123,302991072,46300492,263710796"));
    const badTeam = await wire({ mode: "teamrank", accounts: "123,123" });
    assert.equal(badTeam.final.kind, "error");
    assert.equal(badTeam.final.code, "accounts");
    assert.equal(badTeam.calls.length, 0, "duplicate account ids never reach the network");
    console.log("PASS bridge 0.10.0: rank points, form, automatic party list, team-rank wire protocol.");

    /* ---------- 4. panel behaviour ---------- */
    const elements = {};
    function panel(id) {
        return elements[id] = { id, text: "", enabled: true, visible: false, classes: {}, IsValid() { return true; },
            SetHasClass(name, on) { this.classes[name] = !!on; },
            FindChildTraverse(child) { return elements[child]; } };
    }
    const root = panel("root"), profilePage = process.argv.includes("--profile");
    root.paneltype = profilePage ? "CitadelProfilePage" : "CitadelProfileCard";
    root.GetParent = () => ({ paneltype: "CitadelContextMenuPlayer", GetParent: () => null });
    const identityName = panel(profilePage ? "SelfName" : "UserName");
    for (const id of ["SeasonalStatsAccount", "SeasonalStatsBridge", "SeasonalStatsOpen", "SeasonalStatsUpdated",
        "SeasonalStatsCurrentRemaining", "SeasonalStatsHeroesTitle",
        "SeasonalStatsHeroesState", "SeasonalStatsHeroesCurrent", "SeasonalStatsHeroesPrevious", "SeasonalStatsPartyState",
        "SeasonalStatsPartyMate0", "SeasonalStatsPartyMate1", "SeasonalStatsPartyMate2", "SeasonalStatsPartyBridge"]) { panel(id); }
    for (const slot of ["Current", "Previous"]) {
        for (const suffix of ["Season", "Value", "Detail", "RankName", "RankImage", "FormRow", "Points"]) { elements["SeasonalStats" + slot + suffix] = panel("SeasonalStats" + slot + suffix); }
        for (let i = 0; i < 5; i++) { panel("SeasonalStats" + slot + "FormWin" + i); panel("SeasonalStats" + slot + "FormLoss" + i); }
        elements["SeasonalStats" + slot + "RankImage"].SetImage = () => {};
    }
    for (const side of ["Best", "Worst"]) { for (let i = 0; i < 3; i++) { panel("SeasonalStats" + side + "Name" + i); panel("SeasonalStats" + side + "Value" + i); } }
    const profileUrls = [], partyUrls = [], scheduled = [], titles = new Map(), urls = [];
    let now = nowSeconds * 1000;
    elements.SeasonalStatsBridge.SetURL = (url) => { if (url.startsWith("https:")) { profileUrls.push(url); } };
    elements.SeasonalStatsPartyBridge.SetURL = (url) => { if (url.startsWith("https:")) { partyUrls.push(url); } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "source/panorama/scripts/seasonal_stats.js"), "utf8"), {
        $: {
            GetContextPanel: () => root,
            Schedule: (delay, cb) => scheduled.push({ delay, cb }),
            RegisterEventHandler: (event, target, cb) => { if (event === "HTMLTitle") { titles.set(target, cb); } else { urls.push([target, cb]); } },
            DispatchEvent: () => {}
        },
        Date: { now: () => now }, Math, JSON, encodeURIComponent, decodeURIComponent, isFinite
    });
    function run(delay) {
        const pending = scheduled.filter((item) => item.delay === delay);
        scheduled.splice(0, scheduled.length, ...scheduled.filter((item) => item.delay !== delay));
        pending.forEach((item) => item.cb());
        return pending.length;
    }
    function tick() { assert.ok(run(.25), "tick is always scheduled"); }
    function select(id) { identityName.accountid = Number(id); elements.SeasonalStatsAccount.text = String(id); tick(); tick(); }
    const request = (url) => new URL(url).searchParams.get("request");
    function emitTitle(target, payload) { titles.get(target)(target, "DLSWR2:" + JSON.stringify(payload)); }
    function partyResponse(values = {}) {
        const url = new URL(partyUrls.at(-1));
        return Object.assign({ kind: "party", account: url.searchParams.get("account"), request: url.searchParams.get("request"),
            total: 4, mates: [
                { id: 302991072, name: "Oebro", wins: 63, matches: 121 },
                { id: 46300492, name: "", wins: 45, matches: 83 },
                { id: 263710796, name: "Third", wins: 33, matches: 65 }
            ] }, values);
    }
    function profileResponse() {
        const url = new URL(profileUrls.at(-1));
        return { kind: "update", done: true, account: url.searchParams.get("account"), request: url.searchParams.get("request"),
            current: { name: "Beta Season 2", key: "a:1", start: pair.current.start, end: pair.current.end,
                stats: { state: "ok", wins: 6, matches: 10, hero_min_matches: 10, best: [{ id: 1, name: "Infernus", wins: 6, matches: 10 }], worst: [] },
                rank: { state: "known", badge: 81 }, form: ["W", "L", "W"], points: 23850 },
            previous: { name: "Beta Season 1", key: "a:0", start: pair.previous.start, end: pair.previous.end,
                stats: { state: "ok", wins: 5, matches: 10, hero_min_matches: 10, best: [{ id: 2, name: "Viscous", wins: 5, matches: 10 }], worst: [] },
                rank: { state: "known", badge: 76 }, form: ["L"], points: null } };
    }

    select(456);
    run(.15);
    assert.equal(profileUrls.length, 1);
    assert.equal(partyUrls.length, 1, "the party bridge is driven independently of the seasonal one");
    const partyURL = new URL(partyUrls[0]);
    assert.equal(partyURL.searchParams.get("mode"), "party");
    assert.equal(partyURL.searchParams.get("v"), "100");
    assert.equal(partyURL.searchParams.get("protocol"), "2");
    assert.equal(partyURL.searchParams.get("check"), null, "no pair-check target is ever sent");
    assert.equal(new URL(profileUrls[0]).searchParams.get("mode"), null, "the seasonal request is unchanged");
    assert.equal(new URL(profileUrls[0]).searchParams.get("v"), "100");
    assert.equal(elements.SeasonalStatsPartyState.text, "Загрузка пати…");
    assert.equal(elements.SeasonalStatsPartyCheckInput, undefined, "the manual ID search was removed from the panel");

    emitTitle(elements.SeasonalStatsPartyBridge, partyResponse());
    assert.equal(elements.SeasonalStatsPartyState.text, "4 напарника по пати");
    assert.equal(elements.SeasonalStatsPartyMate0.text, "Oebro · 121 матч · 52,1%");
    assert.equal(elements.SeasonalStatsPartyMate1.text, "#46300492 · 83 матча · 54,2%", "a name-less mate keeps the id");
    assert.equal(elements.SeasonalStatsPartyMate2.text, "Third · 65 матчей · 50,8%");

    const stale = partyResponse({ request: "pX" });
    emitTitle(elements.SeasonalStatsPartyBridge, stale);
    assert.equal(elements.SeasonalStatsPartyMate0.text, "Oebro · 121 матч · 52,1%", "a foreign request id changes nothing");

    const malformedPoints = profileResponse();
    malformedPoints.current.points = -1;
    emitTitle(elements.SeasonalStatsBridge, malformedPoints);
    assert.equal(elements.SeasonalStatsCurrentValue.text, "—", "a malformed points payload is rejected");

    const malformedForm = profileResponse();
    malformedForm.current.form = ["W", "X"];
    emitTitle(elements.SeasonalStatsBridge, malformedForm);
    assert.equal(elements.SeasonalStatsCurrentValue.text, "—", "a malformed form payload is rejected");

    emitTitle(elements.SeasonalStatsBridge, profileResponse());
    assert.equal(elements.SeasonalStatsCurrentValue.text, "60,0%", "the seasonal panel is unaffected by party data");
    assert.equal(elements.SeasonalStatsCurrentDetail.text, "6 побед · 10 матчей");
    assert.equal(elements.SeasonalStatsCurrentPoints.text, "23 850 очков");
    assert.equal(elements.SeasonalStatsCurrentPoints.visible, true);
    assert.equal(elements.SeasonalStatsPreviousPoints.visible, false, "the previous season has no points line");
    assert.equal(elements.SeasonalStatsCurrentFormRow.visible, true, "form row appears when the season has scored matches");
    assert.equal(elements.SeasonalStatsCurrentFormWin0.visible, true);
    assert.equal(elements.SeasonalStatsCurrentFormLoss0.visible, false);
    assert.equal(elements.SeasonalStatsCurrentFormLoss1.visible, true);
    assert.equal(elements.SeasonalStatsCurrentFormWin1.visible, false);
    assert.equal(elements.SeasonalStatsCurrentFormWin2.visible, true);
    assert.equal(elements.SeasonalStatsCurrentFormWin3.visible, false, "slots past the known form stay hidden");
    assert.equal(elements.SeasonalStatsCurrentFormLoss3.visible, false);
    assert.match(elements.SeasonalStatsCurrentRemaining.text, /^ещё \d+ (день|дня|дней)$/);
    assert.equal(elements.SeasonalStatsUpdated.text, "Seasonal Stats 0.10.2 · Deadlock API");
    assert.equal(elements.SeasonalStatsHeroesCurrent.classes.light, true, "the selected hero tab is highlighted");
    assert.equal(elements.SeasonalStatsHeroesPrevious.classes.light, false);
    assert.equal(elements.SeasonalStatsHeroesCurrent.enabled, true, "the selected hero tab stays enabled");
    assert.equal(elements.SeasonalStatsPreviousFormRow.visible, true);
    assert.equal(elements.SeasonalStatsPreviousFormLoss0.visible, true);
    assert.equal(elements.SeasonalStatsPreviousFormWin0.visible, false);
    root.SeasonalStatsHeroes("previous");
    assert.match(elements.SeasonalStatsHeroesTitle.text, /Beta Season 1/);
    assert.equal(elements.SeasonalStatsBestName0.text, "Viscous");
    assert.equal(elements.SeasonalStatsHeroesPrevious.classes.light, true);
    assert.equal(elements.SeasonalStatsHeroesCurrent.classes.light, false);
    root.SeasonalStatsHeroes("current");

    const beforeTimeout = partyUrls.length;
    select(791);
    assert.equal(elements.SeasonalStatsPartyMate0.text, "", "another player clears the mate list");
    run(.15);
    assert.equal(partyUrls.length, beforeTimeout + 1);
    emitTitle(elements.SeasonalStatsPartyBridge, { kind: "update", account: "791", request: request(partyUrls.at(-1)), done: true });
    assert.equal(elements.SeasonalStatsPartyState.text, "Мост не обновлён: нужен v0.10.0",
        "an outdated bridge is reported instead of hanging");
    assert.equal(elements.SeasonalStatsPartyMate0.text, "");

    select(789);
    run(.15);
    assert.equal(partyUrls.length, beforeTimeout + 2);
    run(25);
    assert.equal(elements.SeasonalStatsPartyState.text, "Пати: время ожидания истекло");

    select(456);
    const cached = partyUrls.length;
    assert.equal(elements.SeasonalStatsPartyState.text, "4 напарника по пати");
    assert.equal(elements.SeasonalStatsPartyMate0.text, "Oebro · 121 матч · 52,1%", "the mate list is cached for five minutes");
    assert.equal(partyUrls.length, cached, "a cached player needs no new party request");
    now += 300001;
    tick();
    run(.15);
    assert.equal(partyUrls.length, cached + 1, "the cache expires after five minutes");
    assert.equal(elements.SeasonalStatsPartyState.text, "Загрузка пати…");

    elements.SeasonalStatsAccount.text = "";
    identityName.accountid = 0;
    tick();
    assert.equal(elements.SeasonalStatsPartyMate0.text, "");
    assert.equal(elements.SeasonalStatsOpen.enabled, false);
    console.log("PASS party panel (" + root.paneltype + "): automatic list, rank points, stale and outdated responses, cache, identity switch.");
})().catch((error) => { console.error(error); process.exitCode = 1; });
