import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { renderLanding } from "../src/landing.mjs";

const output = new URL("../dist/", import.meta.url);
await mkdir(output, { recursive: true });
await Promise.all([
  writeFile(new URL("index.html", output), renderLanding("en", false)),
  ...["styles.css", "client.mjs", "copy.mjs", "receipt.mjs", "view.mjs"].map(
    (file) => copyFile(new URL("../src/" + file, import.meta.url), new URL(file, output)),
  ),
]);
