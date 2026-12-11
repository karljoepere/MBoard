// Loaded before the seed's own modules, which read the environment as they are imported.
// The seed verifies about a hundred accounts through the real route within a minute; the raised
// limit is honoured only with APP_ENV=test (see `verifyEmailRateLimitMax`).
process.env.MBOARD_TEST_VERIFY_EMAIL_RATE_LIMIT_MAX ??= "1000";
