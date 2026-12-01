// Pure helpers for `scripts/desktop-package.ts` (unit-tested in
// `src/lib/desktop-package.test.ts`): target-triple parsing, CLI arguments
// and the Tauri build command.

export type PackageProfile = 'debug' | 'release'

export type PackageOptions = {
  /** Package `debug` profile binaries (fast local installer test). */
  debug: boolean
  /** Print what would happen and exit without changing anything. */
  dryRun: boolean
  /** Pass-through for `tauri build --bundles` (e.g. `nsis`, `nsis,msi`). */
  bundles: string | null
  help: boolean
}

/**
 * Environment for Rust builds started by the packager: no incremental cache
 * and two jobs keep release builds within a modest RAM budget on Windows.
 */
export const LOW_MEMORY_CARGO_ENV = {
  CARGO_INCREMENTAL: '0',
  CARGO_BUILD_JOBS: '2',
} as const

export const PACKAGE_USAGE = `Usage: node scripts/desktop-package.ts [options]

  --debug             package debug-profile binaries instead of release
  --dry-run           print the plan and exit without changing anything
  --bundles <list>    pass-through to \`tauri build --bundles\` (e.g. nsis)
  --help              show this help`

/** The `host:` line of `rustc -vV`. */
export function parseHostTriple(rustcVersionOutput: string): string {
  const match = /^host:\s*(\S+)\s*$/m.exec(rustcVersionOutput)
  if (!match?.[1]) {
    throw new Error('Could not find the "host:" line in `rustc -vV` output.')
  }
  return match[1]
}

export function packageProfile(options: Pick<PackageOptions, 'debug'>): PackageProfile {
  return options.debug ? 'debug' : 'release'
}

export function parsePackageArgs(argv: ReadonlyArray<string>): PackageOptions {
  const options: PackageOptions = {
    debug: false,
    dryRun: false,
    bundles: null,
    help: false,
  }
  const valueOf = (flag: string, index: number): string => {
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--') || value.trim() === '') {
      throw new Error(`${flag} needs a value.`)
    }
    return value
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    const [flag, inline] =
      arg.startsWith('--') && arg.includes('=')
        ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]
        : [arg, undefined]
    const takeValue = (): string => {
      if (inline !== undefined) {
        if (inline.trim() === '') throw new Error(`${flag} needs a value.`)
        return inline
      }
      const value = valueOf(flag, index)
      index++
      return value
    }
    switch (flag) {
      case '--debug':
        options.debug = true
        break
      case '--dry-run':
        options.dryRun = true
        break
      case '--help':
      case '-h':
        options.help = true
        break
      case '--bundles':
        options.bundles = takeValue()
        break
      default:
        throw new Error(`Unknown option: ${arg}`)
    }
  }
  return options
}

/** `tauri` CLI arguments that produce the desktop installer. */
export function tauriBuildArgs(
  bundleConfigPath: string,
  options: Pick<PackageOptions, 'debug' | 'bundles'>,
): string[] {
  const args = ['build', '--config', bundleConfigPath]
  if (options.debug) args.push('--debug')
  if (options.bundles) args.push('--bundles', options.bundles)
  return args
}

/** Installer files among the paths under `target/<profile>/bundle/`. */
export function isInstallerFile(path: string): boolean {
  return /\.(exe|msi|dmg|appimage|deb|rpm)$/i.test(path)
}

export function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}
