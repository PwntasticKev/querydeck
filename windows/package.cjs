// Run from an x64 Visual Studio developer shell with the Windows SDK.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { version } = require("../package.json");
const name = "QueryDeck.Desktop";
// Reserve the major field for the packaging generation. Keep all three app components.
const packageVersion = "1." + version;
const filename = "QueryDeck-" + version + "-x64.msix";
function escapeXml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
function identity(publisher) {
  if (!publisher?.startsWith("CN=") || /[\r\n\0]/.test(publisher))
    throw Error("Set QUERYDECK_PUBLISHER to the signing certificate subject.");
  if (
    !/^\d+\.\d+\.\d+$/.test(version) ||
    version.split(".").some((part) => Number(part) > 65535)
  )
    throw Error("Invalid package version");
  return (
    'Name="' +
    name +
    '" Publisher="' +
    escapeXml(publisher) +
    '" Version="' +
    packageVersion +
    '" ProcessorArchitecture="x64"'
  );
}
function manifest(publisher) {
  return `<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
 xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
 xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
 IgnorableNamespaces="uap rescap">
 <Identity ${identity(publisher)} />
 <Properties><DisplayName>QueryDeck</DisplayName><PublisherDisplayName>QueryDeck</PublisherDisplayName><Logo>Assets\\Logo50.png</Logo></Properties>
 <Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.19041.0"/></Dependencies>
 <Resources><Resource Language="en-us"/></Resources>
 <Applications><Application Id="QueryDeck" Executable="QueryDeck.exe" EntryPoint="Windows.FullTrustApplication">
 <uap:VisualElements DisplayName="QueryDeck" Description="Desktop SQL client" BackgroundColor="transparent"
 Square150x150Logo="Assets\\Logo150.png" Square44x44Logo="Assets\\Logo44.png"/>
 </Application></Applications>
 <Capabilities><rescap:Capability Name="runFullTrust"/></Capabilities>
</Package>`;
}
function installer(publisher, base) {
  const url = new URL(base);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith("/")
  )
    throw Error(
      "Use an HTTPS release directory ending in / without credentials, query or fragment.",
    );
  const root = escapeXml(url.href);
  return `<?xml version="1.0" encoding="utf-8"?>
<AppInstaller xmlns="http://schemas.microsoft.com/appx/appinstaller/2018" Version="${packageVersion}" Uri="${root}QueryDeck.appinstaller">
 <MainPackage ${identity(publisher)} Uri="${root}${filename}"/>
 <UpdateSettings><OnLaunch HoursBetweenUpdateChecks="24"/></UpdateSettings>
</AppInstaller>`;
}
function build() {
  if (process.platform !== "win32")
    throw Error("MSIX packaging requires a Windows SDK host.");
  const {
    QUERYDECK_PUBLISHER: publisher,
    QUERYDECK_CERT_SHA1: cert,
    QUERYDECK_RELEASE_URL: base,
  } = process.env;
  const xml = manifest(publisher);
  if (!/^[0-9a-f]{40}$/i.test(cert || ""))
    throw Error("Provide the existing signing certificate thumbprint.");
  const feed = base ? installer(publisher, base) : null;
  const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: "inherit" });
  run(
    "cargo",
    "build",
    "--release",
    "--locked",
    "--offline",
    "--target",
    "x86_64-pc-windows-msvc",
    "--bin",
    "querydeck",
    "-j",
    "4",
  );
  const out = fs.mkdtempSync(path.join("target", "msix-"));
  const stage = path.join(out, "package");
  fs.mkdirSync(stage);
  fs.cpSync("windows/Assets", path.join(stage, "Assets"), { recursive: true });
  fs.copyFileSync(
    "target/x86_64-pc-windows-msvc/release/querydeck.exe",
    path.join(stage, "QueryDeck.exe"),
  );
  fs.writeFileSync(path.join(stage, "AppxManifest.xml"), xml);
  const output = path.join(out, filename);
  run("makeappx.exe", "pack", "/d", stage, "/p", output);
  run("signtool.exe", "sign", "/sha1", cert, "/fd", "SHA256", output);
  run("signtool.exe", "verify", "/pa", output);
  if (feed) fs.writeFileSync(path.join(out, "QueryDeck.appinstaller"), feed);
  console.log("Verified package in", out);
}
module.exports = { manifest, installer, version };
if (require.main === module) build();
