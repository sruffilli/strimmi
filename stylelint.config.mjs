// webOS 24+ ships Chromium 108+. This gate fails the build when CSS uses a
// feature that engine lacks. The target is read from the "browserslist" field
// in package.json (Chromium 108), shared with the JS gate (eslint-plugin-compat).
export default {
  plugins: ['stylelint-no-unsupported-browser-features'],
  rules: {
    'plugin/no-unsupported-browser-features': [
      true,
      {
        severity: 'error',
        ignore: [],
      },
    ],
  },
};
