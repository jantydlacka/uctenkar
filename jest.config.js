// Local dates are tested against a zone that differs from UTC.
process.env.TZ = 'Europe/Prague';

module.exports = {
  preset: 'jest-expo',
  testPathIgnorePatterns: ['/node_modules/', '/android/', '/dist/'],
};
