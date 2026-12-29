const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { stamp, releaseVersion } = require("../scripts/set-version.cjs");

test("release version keeps major.minor and uses the build number as patch", () => {
  assert.equal(releaseVersion("0.4.0", 17), "0.4.17");
  assert.equal(releaseVersion("1.2.9", "3"), "1.2.3");
  for (const bad of [0, "07", "x", "", 123456])
    assert.throws(() => releaseVersion("0.4.0", bad));
  assert.throws(() => releaseVersion("0.4", 1));
});

test("stamp handles CRLF checkouts (Windows autocrlf)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qd-crlf-"));
  try {
    for (const file of ["package.json", "Cargo.toml", "Cargo.lock"])
      fs.writeFileSync(
        path.join(dir, file),
        fs.readFileSync(file, "utf8").replace(/\r?\n/g, "\r\n"),
      );
    stamp(dir, "0.4.7");
    assert.match(
      fs.readFileSync(path.join(dir, "Cargo.lock"), "utf8"),
      /name = "querydeck"\r\nversion = "0\.4\.7"/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("stamp updates package.json, Cargo.toml and only the querydeck lock entry", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qd-version-"));
  try {
    for (const file of ["package.json", "Cargo.toml", "Cargo.lock"])
      fs.copyFileSync(file, path.join(dir, file));
    stamp(dir, "0.4.42");
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(dir, "package.json"))).version,
      "0.4.42",
    );
    assert.match(
      fs.readFileSync(path.join(dir, "Cargo.toml"), "utf8"),
      /^version = "0\.4\.42"$/m,
    );
    const lock = fs.readFileSync(path.join(dir, "Cargo.lock"), "utf8");
    assert.match(lock, /name = "querydeck"\nversion = "0\.4\.42"/);
    const original = fs.readFileSync("Cargo.lock", "utf8");
    assert.equal(lock.split("\n").length, original.split("\n").length);
    assert.throws(() => stamp(dir, "1.2"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
