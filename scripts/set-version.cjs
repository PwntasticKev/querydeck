#!/usr/bin/env node
// Stamps one release version into package.json, Cargo.toml and Cargo.lock.
// CI runs this on a throwaway checkout. The committed files keep the base version.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const VERSION = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;

function stamp(root, version) {
  if (!VERSION.test(version)) throw new Error(`Invalid version: ${version}`);
  const pkgPath = path.join(root, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  fs.writeFileSync(pkgPath, JSON.stringify({ ...pkg, version }, null, 2) + "\n");

  const cargoPath = path.join(root, "Cargo.toml");
  const cargo = fs.readFileSync(cargoPath, "utf8");
  const nextCargo = cargo.replace(/^version = "[^"]*"$/m, `version = "${version}"`);
  if (nextCargo === cargo && !cargo.includes(`version = "${version}"`))
    throw new Error("Cargo.toml package version not found");
  fs.writeFileSync(cargoPath, nextCargo);

  const lockPath = path.join(root, "Cargo.lock");
  const lock = fs.readFileSync(lockPath, "utf8");
  const nextLock = lock.replace(
    /(\[\[package\]\]\r?\nname = "querydeck"\r?\nversion = )"[^"]*"/,
    `$1"${version}"`,
  );
  if (!/name = "querydeck"\r?\nversion = "/.test(nextLock) || !nextLock.includes(`version = "${version}"`))
    throw new Error("Cargo.lock querydeck entry not found");
  fs.writeFileSync(lockPath, nextLock);
}

// Release version: major.minor from package.json, patch = CI build number.
function releaseVersion(baseVersion, buildNumber) {
  const match = VERSION.exec(baseVersion);
  if (!match) throw new Error(`Invalid base version: ${baseVersion}`);
  const build = String(buildNumber);
  if (!/^[1-9]\d{0,4}$/.test(build)) throw new Error(`Invalid build number: ${build}`);
  return `${match[1]}.${match[2]}.${build}`;
}

module.exports = { stamp, releaseVersion, VERSION };

if (require.main === module) {
  const [command, arg] = process.argv.slice(2);
  const root = path.resolve(__dirname, "..");
  if (command === "next") {
    const base = require(path.join(root, "package.json")).version;
    process.stdout.write(releaseVersion(base, arg) + "\n");
  } else if (command === "stamp") {
    stamp(root, arg);
  } else {
    console.error("Usage: set-version.cjs next <build-number> | stamp <version>");
    process.exit(2);
  }
}
