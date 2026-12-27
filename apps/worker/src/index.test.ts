import { describe, expect, it } from "vitest";

import {
  createObservedFailureSignal,
  environmentSchema,
  expectedWorkerDatabase,
  nextRestRetryDelay,
  shouldLogMqttIngestionSummary,
  startWorker,
  workerFatalDetails
} from "./index";

describe("worker REST retry policy", () => {
  it("uses bounded exponential backoff with jitter", () => {
    expect(nextRestRetryDelay(1, undefined, () => 0)).toBe(48_000);
    expect(nextRestRetryDelay(3, undefined, () => 1)).toBe(288_000);
    expect(nextRestRetryDelay(99, undefined, () => 0.5)).toBe(900_000);
  });

  it("honors Retry-After within conservative bounds", () => {
    expect(nextRestRetryDelay(1, 1)).toBe(60_000);
    expect(nextRestRetryDelay(1, 120)).toBe(120_000);
    // Never longer than a day, whatever BMW asks for.
    expect(nextRestRetryDelay(1, 99_999)).toBe(86_400_000);
  });
});

describe("worker stream failure observation", () => {
  it("observes a failure immediately even before the later race is installed", async () => {
    const signal = createObservedFailureSignal();
    signal.fail(new Error("synthetic_early_stream_failure"));
    await Promise.resolve();
    await signal.promise;
    expect(() => signal.throwIfFailed()).toThrow("synthetic_early_stream_failure");
  });
});

describe("worker lifecycle observability", () => {
  it("bounds MQTT ingestion summaries and ignores duplicate-only envelopes", () => {
    expect(shouldLogMqttIngestionSummary({ inserted: 1, conflicts: 0 }, 0, 60_000)).toBe(true);
    expect(shouldLogMqttIngestionSummary({ inserted: 1, conflicts: 0 }, 60_000, 119_999)).toBe(
      false
    );
    expect(shouldLogMqttIngestionSummary({ inserted: 0, conflicts: 0 }, 0, 120_000)).toBe(false);
    expect(shouldLogMqttIngestionSummary({ inserted: 0, conflicts: 1 }, 60_000, 120_000)).toBe(
      true
    );
  });
});

describe("worker database boundary", () => {
  it("rejects migration roles and the wrong database", () => {
    expect(
      environmentSchema.safeParse({
        APP_ENV: "development",
        DATABASE_WORKER_URL: "postgres://mboard_migrator:synthetic@127.0.0.1:54329/mboard_dev"
      }).success
    ).toBe(false);
    expect(
      environmentSchema.safeParse({
        APP_ENV: "development",
        DATABASE_WORKER_URL: "postgres://mboard_worker:synthetic@127.0.0.1:54329/mboard_test"
      }).success
    ).toBe(false);
  });
});

describe("worker environments (M12a)", () => {
  const keys = { BMW_ENCRYPTION_ACTIVE_VERSION: "1", BMW_ENCRYPTION_KEYS: "1:synthetic" };
  const personal = {
    BMW_PROVIDER: "personal",
    BMW_PERSONAL_ENABLED: "true",
    BMW_PERSONAL_CLIENT_ID: "synthetic-client",
    BMW_ALLOWED_OWNER_EMAIL: "owner@example.invalid",
    ...keys
  };
  const urls = {
    development: "postgres://mboard_worker:synthetic@127.0.0.1:54329/mboard_dev",
    test: "postgres://mboard_test_worker:synthetic@127.0.0.1:54329/mboard_test",
    production: "postgres://mboard_worker:synthetic@postgres:5432/mboard"
  } as const;

  /** M12d: production always needs the web's email settings for the reminders. */
  const email = {
    APP_BASE_URL: "https://mboard.example.invalid",
    EMAIL_DELIVERY_MODE: "external",
    EMAIL_FROM: "MBoard <no-reply@mboard.example.invalid>",
    EMAIL_PROVIDER_API_KEY: "re_synthetic_key"
  };

  it("treats empty optional values from compose as unset", () => {
    const parsed = environmentSchema.parse({
      APP_ENV: "production",
      DATABASE_WORKER_URL: urls.production,
      ...email,
      MBOARD_REMINDERS: "",
      BMW_PERSONAL_CLIENT_ID: "",
      BMW_ALLOWED_OWNER_EMAIL: "",
      BMW_ENCRYPTION_ACTIVE_VERSION: "",
      BMW_ENCRYPTION_KEYS: "",
      HEALTHCHECKS_WORKER_URL: "",
      MBOARD_VERSION: ""
    });
    expect(parsed.BMW_ENCRYPTION_ACTIVE_VERSION).toBeUndefined();
    expect(parsed.MBOARD_VERSION).toBe("dev");
    expect(
      environmentSchema.safeParse({
        APP_ENV: "production",
        DATABASE_WORKER_URL: urls.production,
        ...email,
        ...personal,
        BMW_ENCRYPTION_KEYS: ""
      }).success
    ).toBe(false);
  });

  it("expects each environment's own database and the shared role names", () => {
    expect(expectedWorkerDatabase("development")).toEqual({
      database: "mboard_dev",
      role: "mboard_worker"
    });
    expect(expectedWorkerDatabase("test")).toEqual({
      database: "mboard_test",
      role: "mboard_test_worker"
    });
    expect(expectedWorkerDatabase("production")).toEqual({
      database: "mboard",
      role: "mboard_worker"
    });
    for (const appEnv of ["development", "test", "production"] as const)
      expect(
        environmentSchema.safeParse({
          APP_ENV: appEnv,
          DATABASE_WORKER_URL: urls[appEnv],
          ...(appEnv === "production" ? email : {})
        }).success
      ).toBe(true);
    expect(
      environmentSchema.safeParse({
        APP_ENV: "production",
        DATABASE_WORKER_URL: urls.development,
        ...email
      }).success
    ).toBe(false);
    expect(
      environmentSchema.safeParse({
        APP_ENV: "production",
        DATABASE_WORKER_URL: "postgres://mboard_migrator:synthetic@postgres:5432/mboard",
        ...email
      }).success
    ).toBe(false);
  });

  it("fails closed in production without the complete email settings (M12d)", () => {
    const production = {
      APP_ENV: "production",
      DATABASE_WORKER_URL: urls.production,
      ...email
    };
    const failing = (change: Record<string, string | undefined>) => {
      const parsed = environmentSchema.safeParse({ ...production, ...change });
      return parsed.success ? [] : parsed.error.issues.map(({ path }) => String(path[0]));
    };
    expect(failing({})).toEqual([]);
    expect(environmentSchema.parse(production).MBOARD_REMINDERS).toBe("on");
    for (const field of Object.keys(email))
      expect(failing({ [field]: undefined }), field).toEqual([field]);
    expect(failing({ EMAIL_DELIVERY_MODE: "capture" })).toContain("EMAIL_DELIVERY_MODE");
    expect(failing({ APP_BASE_URL: "http://mboard.example.invalid" })).toEqual(["APP_BASE_URL"]);
    expect(failing({ EMAIL_FROM: "MBoard" })).toEqual(["EMAIL_FROM"]);
    expect(failing({ MBOARD_REMINDERS: "off" })).toEqual([]);
    expect(failing({ MBOARD_REMINDERS: "sometimes" })).toEqual(["MBOARD_REMINDERS"]);
    // The key itself is never part of the error.
    const refused = environmentSchema.safeParse({ ...production, EMAIL_FROM: "MBoard" });
    expect(JSON.stringify(refused.error)).not.toContain(email.EMAIL_PROVIDER_API_KEY);
  });

  it("allows personal BMW in development and production, never in tests", () => {
    for (const appEnv of ["development", "production"] as const)
      expect(
        environmentSchema.safeParse({
          APP_ENV: appEnv,
          DATABASE_WORKER_URL: urls[appEnv],
          ...email,
          ...personal
        }).success
      ).toBe(true);
    expect(
      environmentSchema.safeParse({ APP_ENV: "test", DATABASE_WORKER_URL: urls.test, ...personal })
        .success
    ).toBe(false);
  });

  it("still requires the explicit provider and every personal field", () => {
    for (const appEnv of ["development", "production"] as const) {
      expect(
        environmentSchema.safeParse({
          APP_ENV: appEnv,
          DATABASE_WORKER_URL: urls[appEnv],
          ...personal,
          BMW_PROVIDER: "mock"
        }).success
      ).toBe(false);
      for (const field of [
        "BMW_PERSONAL_CLIENT_ID",
        "BMW_ALLOWED_OWNER_EMAIL",
        "BMW_ENCRYPTION_ACTIVE_VERSION",
        "BMW_ENCRYPTION_KEYS"
      ] as const) {
        const incomplete: Record<string, string> = {
          APP_ENV: appEnv,
          DATABASE_WORKER_URL: urls[appEnv],
          ...email,
          ...personal
        };
        delete incomplete[field];
        expect(environmentSchema.safeParse(incomplete).success).toBe(false);
      }
    }
  });

  it("keeps personal BMW off by default in every environment", () => {
    for (const appEnv of ["development", "test", "production"] as const) {
      const parsed = environmentSchema.parse({
        APP_ENV: appEnv,
        DATABASE_WORKER_URL: urls[appEnv],
        ...(appEnv === "production" ? email : {})
      });
      expect(parsed.BMW_PERSONAL_ENABLED).toBe(false);
      expect(parsed.BMW_PROVIDER).toBe("mock");
      expect(parsed.HEALTHCHECKS_WORKER_URL).toBeUndefined();
      expect(parsed.MBOARD_VERSION).toBe("dev");
    }
  });

  it("needs HTTPS and the web health URL for a Healthchecks ping, and a bounded version", () => {
    const base = { APP_ENV: "production", DATABASE_WORKER_URL: urls.production, ...email };
    expect(
      environmentSchema.safeParse({
        ...base,
        HEALTHCHECKS_WORKER_URL: "https://hc-ping.example.invalid/synthetic",
        MBOARD_WEB_HEALTH_URL: "http://web:3000/api/health"
      }).success
    ).toBe(true);
    expect(
      environmentSchema.safeParse({
        ...base,
        HEALTHCHECKS_WORKER_URL: "https://hc-ping.example.invalid/synthetic"
      }).success
    ).toBe(false);
    expect(
      environmentSchema.safeParse({
        ...base,
        HEALTHCHECKS_WORKER_URL: "http://hc-ping.example.invalid/synthetic",
        MBOARD_WEB_HEALTH_URL: "http://web:3000/api/health"
      }).success
    ).toBe(false);
    // The data check (M12f) needs HTTPS only: the worker pings it by itself.
    for (const [url, valid] of [
      ["https://hc-ping.example.invalid/synthetic", true],
      ["http://hc-ping.example.invalid/synthetic", false],
      ["hc-ping", false]
    ] as const)
      expect(environmentSchema.safeParse({ ...base, HEALTHCHECKS_DATA_URL: url }).success).toBe(
        valid
      );
    expect(
      environmentSchema.parse({ ...base, HEALTHCHECKS_DATA_URL: "" }).HEALTHCHECKS_DATA_URL
    ).toBeUndefined();
    expect(environmentSchema.safeParse({ ...base, MBOARD_VERSION: "v0.12.0" }).success).toBe(true);
    expect(environmentSchema.safeParse({ ...base, MBOARD_VERSION: "v0.12 0" }).success).toBe(false);
  });
});

describe("the worker's last log line (M12e)", () => {
  const fatal = async (source: Record<string, string>) =>
    workerFatalDetails(await startWorker(source).catch((error: unknown) => error));
  const settings = {
    APP_ENV: "development",
    DATABASE_WORKER_URL: "postgres://mboard_worker:synthetic-secret@127.0.0.1:1/mboard_dev"
  };

  it("names the invalid settings, each once, and never a value", async () => {
    const details = await fatal({
      ...settings,
      DATABASE_WORKER_URL: "postgres://mboard_migrator:synthetic-secret@127.0.0.1:1/other",
      MBOARD_REMINDERS: "synthetic-secret"
    });
    // A field's own rule fails first; the rules between fields run only when every field is valid.
    expect(details).toEqual({
      errorCode: "worker_configuration_invalid",
      settings: ["MBOARD_REMINDERS"]
    });
    expect(
      await fatal({ ...settings, BMW_PROVIDER: "personal", BMW_PERSONAL_ENABLED: "true" })
    ).toEqual({
      errorCode: "worker_configuration_invalid",
      settings: [
        "BMW_PERSONAL_CLIENT_ID",
        "BMW_ALLOWED_OWNER_EMAIL",
        "BMW_ENCRYPTION_ACTIVE_VERSION",
        "BMW_ENCRYPTION_KEYS"
      ]
    });
  });

  it("names the keyring settings when the keyring can't be read", async () => {
    const details = await fatal({
      ...settings,
      BMW_ENCRYPTION_ACTIVE_VERSION: "1",
      BMW_ENCRYPTION_KEYS: "1:synthetic-secret"
    });
    expect(details).toEqual({
      errorCode: "worker_configuration_invalid",
      settings: ["BMW_ENCRYPTION_KEYS", "BMW_ENCRYPTION_ACTIVE_VERSION"]
    });
  });

  it("has its own code for an unreachable database", async () => {
    // Port 1 refuses the connection at once.
    expect(await fatal(settings)).toEqual({ errorCode: "database_unreachable" });
    expect(workerFatalDetails(Object.assign(new Error("starting"), { code: "57P03" }))).toEqual({
      errorCode: "database_unreachable"
    });
    expect(
      workerFatalDetails(
        new AggregateError([Object.assign(new Error("refused"), { code: "ECONNREFUSED" })])
      )
    ).toEqual({ errorCode: "database_unreachable" });
    expect(workerFatalDetails(Object.assign(new Error("other"), { code: "42501" }))).toEqual({
      errorCode: "unexpected_worker_error"
    });
  });
});
