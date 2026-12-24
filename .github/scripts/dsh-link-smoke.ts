import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { createLaunchEnvironmentSnapshot, type LaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import type { BehaviorContext } from './dsh-behavior-smoke.js'

const [mode, entry, workspace = process.cwd(), activationFlag] = process.argv.slice(2)
assert.ok(mode === 'prepare' || mode === 'verify', 'Expected prepare or verify mode.')
assert.ok(entry, 'Expected the installed DSH profile boot module path.')
assert.ok(activationFlag === undefined || activationFlag === '--activation-only', 'Expected no option or --activation-only.')
assert.ok(process.env.DSH_HOME, 'Expected an isolated DSH_HOME.')

interface PluginFiber {
  readonly state: number
  readonly error?: unknown
}

interface PluginRuntime {
  readonly name?: string
  readonly fibers: Iterable<PluginFiber>
}

interface SmokeContext {
  get<T = unknown>(key: string): T
  readonly registry: {
    values(): Iterable<PluginRuntime>
  }
}

interface ProfileBoot {
  initializeProfileFromDefault(profile: string, platform: string): void
  runProfile(options: {
    environment: LaunchEnvironmentSnapshot
    profile: string
    patchFiles: string[]
    args: string[]
  }): Promise<{
    ctx: SmokeContext & BehaviorContext
    shutdown: { shutdown(exitCode: number): Promise<void> }
  }>
}

interface BehaviorModule {
  verifyDshBehavior(context: BehaviorContext, workspace: string): Promise<void>
}

const { initializeProfileFromDefault, runProfile } = await import(pathToFileURL(entry).href) as ProfileBoot
const profile = 'ci-smoke'
const activeFiberState = 2

if (mode === 'prepare') {
  initializeProfileFromDefault(profile, 'web')
} else {
  const { ctx, shutdown } = await runProfile({
    environment: createLaunchEnvironmentSnapshot([
      { source: 'process', values: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)) },
    ]),
    profile,
    patchFiles: [],
    // Keep the smoke boot non-interactive and let the OS choose a free port.
    args: ['--no-open', '--port', '0'],
  })

  let exitCode = 1
  try {
    const profileContext = ctx.get<{ dir: string }>('profileContext')
    const linkedPackage = `${profileContext.dir}/node_modules/dsh-timeline-fix`
    assert.equal(realpathSync(linkedPackage), realpathSync(workspace), 'The profile must load the repository through its local link.')
    assert.ok(ctx.get('timeline'), 'The official Timeline service must be active for the plugin smoke test.')

    const runtime = [...ctx.registry.values()].find(candidate => candidate.name === 'timeline-fix')
    assert.ok(runtime, 'The linked timeline-fix Host plugin must be registered in the DSH runtime.')
    const fibers = [...runtime.fibers]
    assert.ok(fibers.length > 0, 'The linked timeline-fix Host plugin must have a live fiber.')
    const inactive = fibers.filter(fiber => fiber.state !== activeFiberState)
    assert.equal(
      inactive.length,
      0,
      `The linked timeline-fix Host plugin must activate with Timeline; observed: ${inactive.map(fiber => String(fiber.error ?? fiber.state)).join(', ')}`,
    )
    if (activationFlag !== '--activation-only') {
      // The runner executes TypeScript with Node's built-in stripping, so keep this as a
      // runtime URL: NodeNext rejects a statically typed .ts import without a compiler option.
      const behaviorModule = await import(new URL('./dsh-behavior-smoke.ts', import.meta.url).href) as BehaviorModule
      await behaviorModule.verifyDshBehavior(ctx, workspace)
    }
    exitCode = 0
  } finally {
    await shutdown.shutdown(exitCode)
  }
}
