const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { manifest, installer, version } = require("../windows/package.cjs");

test("release versions and identities remain stable", () => {
  const cargo = fs.readFileSync("Cargo.toml", "utf8");
  assert.ok(cargo.includes('version = "' + version + '"'));
  assert.equal(require("../package.json").name, "querydeck");
  const xml = manifest("CN=Example & Co");
  assert.ok(xml.includes('Name="QueryDeck.Desktop"'));
  assert.ok(xml.includes('Publisher="CN=Example &amp; Co"'));
  assert.ok(xml.includes('Version="1.' + version + '"'));
  assert.ok(xml.includes('Executable="QueryDeck.exe"'));
  for (const file of xml.match(/Assets\\[a-z0-9]+.png/gi)) {
    assert.ok(fs.existsSync("windows/" + file.replaceAll("\\", "/")));
  }
  assert.throws(() => manifest(""));
});
test("update feed is opt-in, HTTPS only and cannot force shutdown or downgrade", () => {
  for (const url of [
    "file:///tmp/",
    "http://example.invalid/",
    "https://example.invalid/?secret=x",
    "https://a:b@example.invalid/",
    "https://example.invalid/#fragment",
  ])
    assert.throws(() => installer("CN=Example", url));
  const xml = installer("CN=Example", "https://example.invalid/releases/");
  assert.ok(
    xml.includes(
      "https://example.invalid/releases/QueryDeck-" + version + "-x64.msix",
    ),
  );
  assert.match(xml, /HoursBetweenUpdateChecks="24"/);
  assert.doesNotMatch(
    xml,
    /ForceUpdateFromAnyVersion|UpdateBlocksActivation="true"/,
  );
});

test("desktop deck icons have the right sizes and transparent margins", () => {
  for (const size of [44, 50, 150]) {
    const png = fs.readFileSync("windows/Assets/Logo" + size + ".png");
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
  const bytes = fs.readFileSync("windows/window.rgba");
  assert.equal(bytes.length, 64 * 64 * 4);
  const alpha = (x, y) => bytes[(y * 64 + x) * 4 + 3];
  for (let i = 0; i < 64; i++) {
    assert.equal(alpha(0, i) + alpha(63, i) + alpha(i, 0) + alpha(i, 63), 0);
  }
  // Command mark at 64px. Check the chevron, cursor, deck and both wheels.
  for (const [x, y] of [
    [28, 20],
    [42, 32],
    [32, 45],
    [18, 55],
    [46, 55],
  ])
    assert.ok(alpha(x, y) > 200, "Missing ink at " + x + "," + y);
  assert.equal(alpha(50, 14), 0);
  assert.equal(alpha(32, 55), 0);
  assert.equal(alpha(42, 39), 0);
  assert.equal(
    fs.readFileSync("ui/QueryDeck.icns").toString("ascii", 0, 4),
    "icns",
  );
});
