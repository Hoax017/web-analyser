// Rebuilds the app and replaces the installed version with the fresh build (Windows, NSIS installer).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NSIS_DIR = path.join(ROOT, "src-tauri", "target", "release", "bundle", "nsis");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} a échoué (code ${result.status}).`);
}

function latestInstaller() {
  const installers = fs
    .readdirSync(NSIS_DIR)
    .filter((name) => name.endsWith("-setup.exe"))
    .map((name) => path.join(NSIS_DIR, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (installers.length === 0) throw new Error(`Aucun installeur NSIS trouvé dans ${NSIS_DIR}.`);
  return installers[0];
}

try {
  if (process.platform !== "win32") throw new Error("app:update n'est disponible que sous Windows.");

  console.log("[+] Compilation de l'application…");
  run("npx", ["tauri", "build", "--bundles", "nsis"], { shell: true });

  const installer = latestInstaller();
  console.log(`[+] Installation de ${path.basename(installer)}…`);
  // /S = silent install: replaces the installed version (closing the running app if needed).
  run(installer, ["/S"]);
  console.log("[✔] Application mise à jour.");
} catch (error) {
  console.error(`\n[-] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
