import { build } from "esbuild";

await build({
  entryPoints: ["browser-app/src/live-editor.js"],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["es2020"],
  outfile: "browser-app/public/live-editor.js",
  legalComments: "eof",
  minify: true,
  sourcemap: false,
});
