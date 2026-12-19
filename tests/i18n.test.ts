import assert from 'node:assert/strict'
import test from 'node:test'
import { dictionaries, LOCALE_NAMESPACE, t } from '../src/client/i18n.ts'

type DictionaryKey = keyof typeof dictionaries.en

const placeholders = (text: string): string[] =>
  [...new Set([...text.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)].map(match => match[1] ?? ''))].sort()

test('English and Chinese dictionaries have identical keys, non-empty copy, and placeholder sets', () => {
  assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort())
  for (const key of Object.keys(dictionaries.en) as DictionaryKey[]) {
    assert.ok(dictionaries.en[key].length > 0, `${key} is blank in English`)
    assert.ok(dictionaries.zh[key].length > 0, `${key} is blank in Chinese`)
    assert.deepEqual(placeholders(dictionaries.zh[key]), placeholders(dictionaries.en[key]), key)
    const values = Object.fromEntries(placeholders(dictionaries.en[key]).map(name => [name, `literal-${name}`]))
    for (const language of ['en', 'zh'] as const) {
      assert.doesNotMatch(t(language, key, values), /\{[A-Za-z][A-Za-z0-9]*\}/, key)
    }
  }
})

test('translation interpolates literal values once and never interprets templates', () => {
  const literal = 'plugin-{ref}-$&'
  assert.ok(t('zh', 'outcome.keptActive', { titles: literal }).includes(literal))
  assert.equal(t('en', 'manager.confirmTitle', { count: 2 }), 'Delete 2 selected task trees?')
  assert.equal(t('zh', 'manager.confirmTitle', { count: 2 }), '确认删除所选的 2 棵任务树？')
  assert.equal(t('en', 'manager.selectTree', {}), 'Select task tree {title}')
  const params: Record<string, string> = { title: 'Plan' }
  assert.equal(t('en', 'manager.selectTree', params), 'Select task tree Plan')
})

test('the client registers its dictionaries under the stable locale namespace', () => {
  assert.equal(LOCALE_NAMESPACE, 'timelineFix')
  assert.ok(Object.keys(dictionaries.en).length > 20)
})
