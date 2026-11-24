// Cursor can inject a session-specific browser cache that disappears between launches.
// Clear that override before Playwright reads it so setup and the server use its normal cache.
if (process.env.PLAYWRIGHT_BROWSERS_PATH?.split(/[\\/]/).includes('cursor-sandbox-cache')) {
  delete process.env.PLAYWRIGHT_BROWSERS_PATH;
}
