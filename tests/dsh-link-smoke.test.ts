import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../.github/scripts/dsh-link-smoke.ts', import.meta.url))
const markerName = 'DSH_LINK_SMOKE_MARKER'

test('smoke boots the web profile without opening a browser and verifies the linked plugin is active', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-link-smoke-'))
  try {
    const workspace = join(root, 'workspace')
    const profile = join(root, 'profile')
    await mkdir(workspace)
    const profileBoot = join(root, 'profile-boot.mjs')
    const events = join(root, 'events.json')
    await mkdir(join(profile, 'node_modules'), { recursive: true })
    await symlink(workspace, join(profile, 'node_modules', 'dsh-timeline-fix'), 'dir')
    await writeFile(profileBoot, `
      import assert from 'node:assert/strict';
      import { writeFile } from 'node:fs/promises';
      export async function runProfile(options) {
        assert.equal(options.profile, 'ci-smoke');
        assert.deepEqual(options.patchFiles, []);
        assert.deepEqual(options.args, ['--no-open', '--port', '0']);
        assert.equal(typeof options.environment.get, 'function');
        assert.equal(typeof options.environment.getFrom, 'function');
        assert.deepEqual(options.environment.get(${JSON.stringify(markerName)}), { value: 'smoke-marker', source: 'process' });
        assert.equal(options.environment.getFrom(${JSON.stringify(markerName)}, ['process'])?.value, 'smoke-marker');
        const events = {
          profile: options.profile,
          marker: options.environment.get(${JSON.stringify(markerName)})?.value,
          fromMarker: options.environment.getFrom(${JSON.stringify(markerName)}, ['process'])?.value,
        };
        const context = {
          get(key) {
            if (key === 'profileContext') return { dir: ${JSON.stringify(profile)} };
            if (key === 'timeline') return { edit() {}, append() {}, stateOf() {} };
            if (key === 'llm') return undefined;
            throw new Error('Unexpected context key: ' + key);
          },
          registry: {
            values() {
              return [{ name: 'timeline-fix', fibers: [{ state: Number(process.env.PLUGIN_STATE ?? '2') }] }];
            },
          },
        };
        return {
          ctx: context,
          shutdown: { async shutdown(exitCode) {
            events.exitCode = exitCode;
            await writeFile(${JSON.stringify(events)}, JSON.stringify(events));
          } },
        };
      }
    `)

    const env = { ...process.env, DSH_HOME: join(root, 'dsh-home'), [markerName]: 'smoke-marker' }
    const result = spawnSync(
      process.execPath,
      [script, 'verify', profileBoot, workspace, '--activation-only'],
      { encoding: 'utf8', env },
    )
    assert.equal(result.status, 0, `script failed: ${result.error ?? ''}\n${result.stdout}\n${result.stderr}`)
    assert.deepEqual(JSON.parse(await readFile(events, 'utf8')), {
      profile: 'ci-smoke',
      marker: 'smoke-marker',
      fromMarker: 'smoke-marker',
      exitCode: 0,
    })

    const failed = spawnSync(process.execPath, [script, 'verify', profileBoot, workspace, '--activation-only'], {
      encoding: 'utf8',
      env: { ...env, PLUGIN_STATE: '0' },
    })
    assert.notEqual(failed.status, 0)
    assert.match(failed.stderr, /must activate with Timeline/)
    assert.equal(JSON.parse(await readFile(events, 'utf8')).exitCode, 1)

    const behavior = spawnSync(process.execPath, [script, 'verify', profileBoot, workspace], {
      encoding: 'utf8',
      env,
    })
    assert.notEqual(behavior.status, 0, 'Default verification must enter behavior mode after plugin activation')
    assert.match(behavior.stderr, /real LLM registry/)
    assert.equal(JSON.parse(await readFile(events, 'utf8')).exitCode, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
