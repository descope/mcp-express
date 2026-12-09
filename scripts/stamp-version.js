// npm runs this as prepack: semantic-release has written the release version to package.json by then,
// but dist was built before it, so stamp the version into the built files.
import { readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
for (const file of ["dist/esm/clientHeaders.js", "dist/cjs/clientHeaders.js"]) {
  const built = readFileSync(file, "utf8");
  const stamped = built.replace(
    /VERSION = "[^"]*"/,
    `VERSION = ${JSON.stringify(version)}`,
  );
  if (
    stamped === built &&
    !built.includes(`VERSION = ${JSON.stringify(version)}`)
  ) {
    throw new Error(`${file}: VERSION assignment not found`);
  }
  writeFileSync(file, stamped);
}
console.log(`stamped mcp-express ${version}`);
