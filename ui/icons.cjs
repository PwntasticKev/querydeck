// Rasterize the same React mark and palette used in the desktop app.
const { buildSync } = require("esbuild");
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const dir = "target/QueryDeck.iconset";

async function render(page, size, raw = false) {
  return page.evaluate(
    async ({ pixels, raw }) => {
      window.drawDeck(pixels);
      const svg = document.querySelector("svg");
      for (const node of svg.querySelectorAll("[fill],[stroke]")) {
        for (const key of ["fill", "stroke"]) {
          if (node.hasAttribute(key))
            node.setAttribute(key, getComputedStyle(node)[key]);
        }
      }
      const img = new Image();
      img.src =
        "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg.outerHTML);
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = pixels;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return raw
        ? Array.from(ctx.getImageData(0, 0, pixels, pixels).data)
        : canvas.toDataURL().split(",")[1];
    },
    { pixels: size, raw },
  );
}

async function main() {
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<div id="root" class="app"></div>');
    await page.addStyleTag({ path: "ui/studio.css" });
    const script = buildSync({
      write: false,
      bundle: true,
      stdin: {
        resolveDir: process.cwd(),
        loader: "jsx",
        contents: `
    import React from "react";
    import {flushSync} from "react-dom";
    import {createRoot} from "react-dom/client";
    import {Mark} from "./ui/Brand.jsx";
    const root=createRoot(document.getElementById("root"));
    window.drawDeck=size=>flushSync(()=>root.render(<Mark key={size} size={size}/>));
  `,
      },
    });
    await page.addScriptTag({ content: script.outputFiles[0].text });
    fs.mkdirSync(dir, { recursive: true });
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const pixels = size * scale;
        const name =
          "icon_" + size + "x" + size + (scale === 2 ? "@2x" : "") + ".png";
        fs.writeFileSync(
          dir + "/" + name,
          await render(page, pixels),
          "base64",
        );
      }
    }
    fs.copyFileSync(dir + "/icon_512x512@2x.png", "ui/QueryDeck.png");
    for (const size of [44, 50, 150]) {
      fs.writeFileSync(
        "windows/Assets/Logo" + size + ".png",
        await render(page, size),
        "base64",
      );
    }
    fs.writeFileSync(
      "windows/window.rgba",
      Buffer.from(await render(page, 64, true)),
    );
    if (process.platform === "darwin")
      execFileSync("iconutil", ["-c", "icns", dir, "-o", "ui/QueryDeck.icns"]);
  } finally {
    await browser.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
