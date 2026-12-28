import { fitSquare } from "./projects.mjs";

// Sharp on a 32px rail tile at 3x, and only a few KB in storage.
const SIZE = 96;
const MAX_BYTES = 10 * 1024 * 1024;
export const imageTypes =
  "image/png,image/jpeg,image/webp,image/gif,image/svg+xml";

function dataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read this file."));
    reader.readAsDataURL(file);
  });
}

// Redraws the chosen file as a small PNG, so nothing else from it is kept.
export async function readProjectImage(file) {
  if (file.size > MAX_BYTES) throw new Error("Choose an image up to 10 MB.");
  const image = new Image();
  image.src = await dataUrl(file);
  try {
    await image.decode();
  } catch {
    throw new Error("Choose a PNG, JPEG, WebP, GIF or SVG image.");
  }
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = "high";
  const at = fitSquare(image.naturalWidth, image.naturalHeight, SIZE);
  context.drawImage(image, at.x, at.y, at.width, at.height);
  return canvas.toDataURL("image/png");
}
