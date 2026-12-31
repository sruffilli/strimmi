import compat from 'eslint-plugin-compat';
import tsParser from '@typescript-eslint/parser';
import { focusRules } from './scripts/eslint-focus-rules.mjs';

// Focus handling lives in src/navigation/. The one inline disable left is a
// pointer listener that is not about focus, and it says why; an unused
// disable is an error, so deleting a site must delete its comment.
export const FOCUS_RULE_FILES = {
  files: ['src/**/*.ts'],
  ignores: ['src/**/*.test.ts', 'src/test/**', 'src/navigation/**'],
};
export const FOCUS_RULES = ['no-ring-writer', 'no-raw-pointer-listener', 'no-scroll-into-view'];

// webOS 24+ ships Chromium 108+. esbuild targets chrome108 for syntax, and
// compat/compat reads the "browserslist" field in package.json (shared with the
// CSS gate) to flag APIs missing on Chromium 108.
export default [
  {
    // shared/ runs in the app too, so it meets the same Chromium 108 gate.
    files: ['src/**/*.ts', 'shared/**/*.ts'],
    ignores: ['shared/**/*.test.ts'],
    plugins: {
      compat,
    },
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      'compat/compat': 'error',
      'no-restricted-syntax': [
        'error',
        {
          // A raw class write can't see a ring FocusRing parked, so a later
          // return of the keys would show two (see src/navigation/focus-ring.ts).
          selector: "CallExpression[callee.object.property.name='classList'][arguments.0.value='focused']",
          message: "Request the focus ring through a focus scope (navigation/focus-scope).",
        },
      ],
    },
  },
  {
    // Tests run in Node under vitest, never on the webOS WebView, so the
    // Chromium 108 compatibility gate does not apply to them.
    files: ['src/**/*.test.ts'],
    plugins: { compat },
    rules: {
      'compat/compat': 'off',
      'no-restricted-syntax': 'off',
    },
  },
  {
    // shared/ is the contract between the app, the bundled service, and the
    // phone page; it reaches nothing outside itself.
    files: ['shared/**/*.ts'],
    ignores: ['shared/**/*.test.ts'],
    languageOptions: { parser: tsParser, ecmaVersion: 'latest', sourceType: 'module' },
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{ regex: '^(?!\\./[^/]+$)', message: 'shared/ imports only its siblings.' }],
      }],
    },
  },
  {
    ...FOCUS_RULE_FILES,
    plugins: { focus: { rules: focusRules } },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: Object.fromEntries(FOCUS_RULES.map((rule) => [`focus/${rule}`, 'error'])),
  },
];
