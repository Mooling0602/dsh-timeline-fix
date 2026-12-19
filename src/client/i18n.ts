import { en } from './locales/en.ts'
import { zh } from './locales/zh.ts'

/** Locale namespace registered with the DSH client locale service. */
export const LOCALE_NAMESPACE = 'timelineFix'

/** The two complete dictionaries, exported for coverage and placeholder-parity tests. */
export const dictionaries = { en, zh }

/** Languages supplied by this plugin. */
export type LocaleLanguage = keyof typeof dictionaries
/** Stable dictionary keys; the English dictionary defines the compile-time contract. */
export type LocaleKey = keyof typeof en
/** Named interpolation arguments, never executable templates. */
export type LocaleParams = Readonly<Record<string, string | number>>
/** Locale reader bound to this plugin's namespace. */
export type Translate = (key: LocaleKey, params?: LocaleParams) => string

/** Translate owned copy; supplied values are inserted once and never interpreted again. */
export function t(language: LocaleLanguage, key: LocaleKey, params: LocaleParams = {}): string {
  const template: string = dictionaries[language][key]
  return template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (whole, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : whole)
}
