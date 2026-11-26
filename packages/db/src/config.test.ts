import { describe, expect, it } from "vitest";

import { readDatabaseEnvironment } from "./config";

describe("test database isolation", () => {
  const valid = {
    APP_ENV: "test",
    DATABASE_URL: "postgres://mboard_test_app:runtime@127.0.0.1:54329/mboard_test",
    DATABASE_MIGRATION_URL: "postgres://mboard_migrator:migration@127.0.0.1:54329/mboard_test"
  } as const;

  it("accepts only the explicit local test database with distinct roles", () => {
    expect(readDatabaseEnvironment(valid).APP_ENV).toBe("test");
    expect(() =>
      readDatabaseEnvironment({
        ...valid,
        DATABASE_URL: "postgres://mboard_test_app:runtime@127.0.0.1:54329/copy_test",
        DATABASE_MIGRATION_URL: "postgres://mboard_migrator:migration@127.0.0.1:54329/copy_test"
      })
    ).toThrow(/mboard_test/i);
    expect(() =>
      readDatabaseEnvironment({
        ...valid,
        DATABASE_MIGRATION_URL: "postgres://mboard_test_app:migration@127.0.0.1:54329/mboard_test"
      })
    ).toThrow(/distinct/i);
    expect(() =>
      readDatabaseEnvironment({
        ...valid,
        DATABASE_URL: "postgres://mboard_test_app:runtime@192.0.2.10:54329/mboard_test",
        DATABASE_MIGRATION_URL: "postgres://mboard_migrator:migration@192.0.2.10:54329/mboard_test"
      })
    ).toThrow(/loopback/i);
  });
});
