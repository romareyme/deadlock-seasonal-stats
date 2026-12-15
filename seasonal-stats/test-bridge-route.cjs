"use strict";
const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm"), path = require("node:path");
// The deployed router decides which bridge script the game's HTML panel loads, so it is
// tested against the same file that gets uploaded.
const html = fs.readFileSync(path.join(__dirname, "https-bridge/dist/index.html"), "utf8");
const blocks = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
assert.equal(blocks.length, 1, "index.html holds exactly one inline router script");
const source = blocks[0].replace(/^<script>/, "").replace(/<\/script>$/, "");
// Router callbacks run inside a fresh VM realm, so their objects need normalizing.
function plain(value) { return JSON.parse(JSON.stringify(value)); }

function route(search, available = {}) {
    const appended = [], titles = [], calls = [], status = { textContent: "" };
    const document = {
        getElementById: () => status,
        createElement: () => ({}),
        head: { appendChild(script) { appended.push(script); } }
    };
    Object.defineProperty(document, "title", { set(value) { titles.push(value); } });
    const context = { document, location: { search }, URLSearchParams, calls };
    if (available.v5 !== false) { context.seasonStatsBridgeV5 = (config) => calls.push(["v5", config]); }
    if (available.v4 !== false) { context.seasonStatsBridgeV4 = (config) => calls.push(["v4", config]); }
    if (available.v3 !== false) { context.seasonStatsBridgeV3 = (config) => calls.push(["v3", config]); }
    if (available.v2 !== false) { context.seasonStatsBridgeV2 = (config) => calls.push(["v2", config]); }
    if (available.legacy !== false) { context.seasonStatsBridge = (config) => calls.push(["v0", config]); }
    vm.createContext(context);
    vm.runInContext(source, context);
    if (appended.length) { appended[0].onload(); }
    function error() {
        assert.equal(titles.length, 1, "exactly one failure message");
        const prefix = titles[0].slice(0, 7);
        return { prefix, payload: JSON.parse(titles[0].slice(7)) };
    }
    return { appended, titles, status, calls, error };
}

// 0.7.0 and 0.5.0 clients keep their old routes.
let result = route("?account=123&request=p1&protocol=2");
assert.equal(result.appended.length, 1);
assert.equal(result.appended[0].src, "bridge-v070.js?v=070");
assert.deepEqual(plain(result.calls), [["v2", { account: "123", request: "p1" }]]);
assert.equal(result.titles.length, 0);

result = route("?account=123&request=p1");
assert.equal(result.appended[0].src, "bridge.js?v=050");
assert.deepEqual(plain(result.calls), [["v0", { account: "123", request: "p1" }]]);

// 0.9.0 clients keep the 0.9.0 bridge.
result = route("?account=123&request=r1x5&protocol=2&v=090");
assert.equal(result.appended[0].src, "bridge-v090.js?v=090");
assert.deepEqual(plain(result.calls), [["v4", { account: "123", request: "r1x5", mode: "", check: "" }]]);
result = route("?account=123&request=p1z5&protocol=2&v=090&mode=party");
assert.deepEqual(plain(result.calls), [["v4", { account: "123", request: "p1z5", mode: "party", check: "" }]]);

// 0.8.0 clients keep the 0.8.0 bridge.
result = route("?account=123&request=r1x5&protocol=2&v=080");
assert.equal(result.appended[0].src, "bridge-v080.js?v=080");
assert.deepEqual(plain(result.calls), [["v3", { account: "123", request: "r1x5", mode: "", check: "" }]]);
result = route("?account=123&request=p1z5&protocol=2&v=080&mode=party&check=456");
assert.deepEqual(plain(result.calls), [["v3", { account: "123", request: "p1z5", mode: "party", check: "456" }]]);

// 0.10.0: seasonal load with rank points and recent form.
result = route("?account=123&request=r1x5&protocol=2&v=100");
assert.equal(result.appended[0].src, "bridge-v100.js?v=100");
assert.deepEqual(plain(result.calls), [["v5", { account: "123", request: "r1x5", mode: "", check: "" }]]);

// 0.10.0: automatic party list (the check parameter is never sent by the new mod).
result = route("?account=123&request=p1z5&protocol=2&v=100&mode=party");
assert.deepEqual(plain(result.calls), [["v5", { account: "123", request: "p1z5", mode: "party", check: "" }]]);
assert.equal("check" in plain(result.calls)[0][1], true, "router keeps the legacy check pass-through for old bridges");

// 0.10.0: in-match team rank lookup (no single account, up to 12 unique ids).
result = route("?request=h1x5&protocol=2&v=100&mode=teamrank&accounts=101,102,103");
assert.equal(result.appended[0].src, "bridge-v100.js?v=100");
assert.deepEqual(plain(result.calls), [["v5", { request: "h1x5", mode: "teamrank", accounts: "101,102,103" }]]);

// Team rank input validation never reaches the network.
for (const search of [
    "?request=h1x5&protocol=2&v=100&mode=teamrank",
    "?request=h1x5&protocol=2&v=100&mode=teamrank&accounts=101,101",
    "?request=h1x5&protocol=2&v=100&mode=teamrank&accounts=101,0",
    "?request=h1x5&protocol=2&v=100&mode=teamrank&accounts=101,4294967296",
    "?request=h1x5&protocol=2&v=100&mode=teamrank&accounts=" + Array.from({ length: 13 }, (_, i) => 100 + i).join(",")
]) {
    result = route(search);
    assert.equal(result.appended.length, 0, "no script for " + search);
    assert.equal(result.error().payload.code, "accounts", search);
}
result = route("?request=bad%20request&protocol=2&v=100&mode=teamrank&accounts=101");
assert.equal(result.error().payload.code, "request");
result = route("?account=123&request=h1x5&protocol=2&v=090&mode=teamrank&accounts=101");
assert.equal(result.error().payload.code, "mode", "team rank mode requires bridge v100");

// A 0.8.0 mod against an older router: the party request is refused instead of hanging.
result = route("?account=123&request=p1z5&protocol=2&mode=party");
assert.equal(result.appended.length, 0, "no script is loaded for an unanswerable party request");
assert.deepEqual(plain(result.error().payload), { kind: "error", code: "bridge", account: "123", request: "p1z5" });

// The deployed host answers a missing bridge file with index.html and HTTP 200.
result = route("?account=123&request=r1x5&protocol=2&v=100", { v5: false });
assert.equal(result.error().payload.code, "bridge", "a missing bridge-v100.js must not look like a timeout");
result = route("?request=h1x5&protocol=2&v=100&mode=teamrank&accounts=101", { v5: false });
assert.equal(result.error().payload.code, "bridge");
result = route("?account=123&request=r1x5&protocol=2&v=090", { v4: false });
assert.equal(result.error().payload.code, "bridge");
result = route("?account=123&request=r1x5&protocol=2&v=080", { v3: false });
assert.equal(result.error().payload.code, "bridge", "a missing bridge-v080.js must not look like a timeout");
result = route("?account=123&request=p1z5&protocol=2", { v2: false });
assert.equal(result.error().prefix, "DLSWR2:", "0.7.0 keeps its protocol prefix");
assert.equal(result.error().payload.code, "bridge");
result = route("?account=123&request=p1&protocol=1", { legacy: false });
assert.equal(result.error().prefix, "DLSWR1:", "0.5.0 protocol keeps DLSWR1");

// Invalid input never reaches the network.
for (const search of ["", "?account=0&request=p1&v=100", "?account=123&request=a%20b&v=100",
    "?account=4294967296&request=p1&v=100", "?account=123&v=100"]) {
    result = route(search);
    assert.equal(result.appended.length, 0, "no script for " + search);
    assert.equal(result.titles.length, 0, "no payload for " + search);
    assert.match(result.status.textContent, /Мост загрузки/, "the human-facing page explains itself");
}
assert.equal(route("?account=123&request=p1&v=100&check=0").error().payload.code, "check");
assert.equal(route("?account=123&request=p1&v=100&check=123").error().payload.code, "check", "self-check rejected");
assert.equal(route("?account=123&request=p1&v=100&mode=full").error().payload.code, "mode");
assert.equal(route("?account=123&request=p1&v=080&mode=full").error().payload.code, "mode",
    "an unknown mode is rejected for every version");

// A network-level failure still reaches the mod.
result = route("?account=123&request=p1&protocol=2&v=100");
result.appended[0].onerror();
assert.deepEqual(plain(result.error().payload), { kind: "error", code: "network", account: "123", request: "p1" });
result = route("?request=h1x5&protocol=2&v=100&mode=teamrank&accounts=101,102");
result.appended[0].onerror();
assert.deepEqual(plain(result.error().payload), { kind: "error", code: "network", account: "", request: "h1x5" });
console.log("PASS bridge router: 0.5/0.7/0.8/0.9/0.10 routes, team rank validation, missing-file detection, input validation.");
