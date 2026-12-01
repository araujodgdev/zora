// pnpm desktop:package [--debug] [--dry-run] [--bundles <list>]
//
// Builds the Zora Desktop installer (lightweight Tauri v2 shell).
//
//   1. Reads the host target triple from `rustc -vV`.
//   2. Runs the local @tauri-apps/cli `tauri build --config src-tauri/tauri.bundle.conf.json`
//      in desktop/.
//   3. Prints the installers under desktop/src-tauri/target/<profile>/bundle/.
//
// --debug packages debug-profile binaries (fast local installer test);
// --dry-run prints the resolved plan and exits without changing anything.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  LOW_MEMORY_CARGO_ENV,
  PACKAGE_USAGE,
  formatMiB,
  isInstallerFile,
  packageProfile,
  parseHostTriple,
  parsePackageArgs,
  tauriBuildArgs,
} from './lib/desktop-package.ts'
import type { PackageOptions } from './lib/desktop-package.ts'

let options: PackageOptions
try {
  options = parsePackageArgs(process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  console.error(PACKAGE_USAGE)
  process.exit(1)
}
if (options.help) {
  console.log(PACKAGE_USAGE)
  process.exit(0)
}

const projectRoot = resolve(import.meta.dirname, '..')
const desktopDir = join(projectRoot, 'desktop')
const tauriDir = join(desktopDir, 'src-tauri')
const bundleConfig = join(tauriDir, 'tauri.bundle.conf.json')
const tauriCli = join(projectRoot, 'node_modules', '@tauri-apps', 'cli', 'tauri.js')
const profile = packageProfile(options)
const buildEnv = { ...process.env, ...LOW_MEMORY_CARGO_ENV }

function run(command: string, args: string[], cwd: string): void {
  console.log(`\n> ${[command, ...args].join(' ')}  (in ${cwd})`)
  // Direct executables only (no shell, no pnpm.cmd shims).
  const result = spawnSync(command, args, { cwd, env: buildEnv, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) {
    console.error(`Command failed with exit code ${result.status}.`)
    process.exit(result.status ?? 1)
  }
}

// 1. Host target triple.
const rustc = spawnSync('rustc', ['-vV'], { encoding: 'utf8' })
if (rustc.error || rustc.status !== 0) {
  console.error('Could not run `rustc -vV`. Is the Rust toolchain installed and on PATH?')
  process.exit(1)
}
const triple = parseHostTriple(rustc.stdout)

const tauriArgs = [tauriCli, ...tauriBuildArgs(bundleConfig, options)]
const bundleDir = join(tauriDir, 'target', profile, 'bundle')

console.log(`Zora Desktop packager`)
console.log(`  target triple : ${triple}`)
console.log(`  profile       : ${profile}`)
console.log(`  bundle config : ${bundleConfig}`)

if (options.dryRun) {
  console.log('\nDry run: nothing is built, copied or removed.')
  console.log(`\nTauri build: ${process.execPath} ${tauriArgs.join(' ')}  (in ${desktopDir})`)
  if (!existsSync(tauriCli)) {
    console.log('  (local @tauri-apps/cli is NOT installed: run pnpm install)')
  }
  console.log(`Installers   : ${bundleDir}`)
  process.exit(0)
}

// 2. Build the installer.
if (!existsSync(tauriCli)) {
  console.error(`Local Tauri CLI not found at ${tauriCli}. Run pnpm install.`)
  process.exit(1)
}
run(process.execPath, tauriArgs, desktopDir)

// 3. Report the installers.
const installers = existsSync(bundleDir)
  ? readdirSync(bundleDir, { recursive: true, encoding: 'utf8' })
      .map((entry) => join(bundleDir, entry))
      .filter((path) => isInstallerFile(path) && statSync(path).isFile())
  : []
if (installers.length === 0) {
  console.log(`\nNo installers found under ${bundleDir}.`)
} else {
  console.log('\nInstallers:')
  for (const path of installers) console.log(`  ${path} (${formatMiB(statSync(path).size)})`)
}
