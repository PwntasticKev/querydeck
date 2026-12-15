// Keep test runs on the requested build. Never fall back to a stale debug binary.
module.exports =
  process.env.QUERYDECK_RELEASE_FIXTURE === "1"
    ? "target/release/fixture"
    : "target/debug/fixture";
