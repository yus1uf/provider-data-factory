/** Unit tests live next to the code (*.spec.ts); integration tests under test/ (*.int-spec.ts). */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testMatch: ['<rootDir>/src/**/*.spec.ts', '<rootDir>/test/**/*.int-spec.ts'],
  testTimeout: 120000,
};
