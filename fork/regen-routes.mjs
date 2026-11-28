// Regenerates apps/web/src/routeTree.gen.ts the way the web build's router plugin does, so a
// merge can take upstream's copy of that file and still end up with the board's route in it.
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const webDir = NodePath.resolve(import.meta.dirname, "../apps/web");
const pluginEntry = NodeModule.createRequire(NodePath.join(webDir, "package.json")).resolve(
  "@tanstack/router-plugin/vite",
);
const generatorEntry = NodeModule.createRequire(pluginEntry).resolve("@tanstack/router-generator");
const { Generator, getConfig } = await import(NodeURL.pathToFileURL(generatorEntry).href);

await new Generator({
  config: getConfig({ autoCodeSplitting: true }, webDir),
  root: webDir,
}).run();
