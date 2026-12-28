import { expect, test, type Page, type TestInfo } from "./fixtures";

import { accountEmail, e2ePassword, LONG_FLOW_TIMEOUT, openPage, signIn } from "./helpers";

// Milestone 12g (ADR-031) in the browser: registration with its emails, the resend button at
// sign-in, the reset texts, the forms before JavaScript runs, and withdrawing a member's access in
// Administration. One seeded administrator per project; the member registers in the test.

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name === "tablet", "Sign-in security runs on desktop and mobile.");
});

const NEW_PASSWORD = "E2E-synthetic-password-456";

const memberEmail = (testInfo: TestInfo) =>
  `e2e-m12g-member-${testInfo.project.name}-${testInfo.retry}@example.invalid`;

/** The newest captured email's link; the page lists the newest first. */
async function newestLink(page: Page, recipient: string, subject: RegExp): Promise<string> {
  await page.goto(`/dev/mailbox?recipient=${encodeURIComponent(recipient)}`);
  const message = page.getByRole("article").filter({ hasText: subject }).first();
  await expect(message).toBeVisible();
  return (
    (await message.getByRole("link", { name: "Open secure action" }).getAttribute("href")) ?? ""
  );
}

/** Fills the sign-in form without expecting to get in. */
async function trySignIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await expect(page.locator("form[data-ready]")).toHaveAttribute("data-ready", "true");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("a member registers, verifies, loses access and gets it back", async ({
  browser,
  page
}, testInfo) => {
  test.setTimeout(LONG_FLOW_TIMEOUT * 2);
  const email = memberEmail(testInfo);
  await signIn(page, accountEmail("m12g-admin", testInfo));
  await openPage(page, "/settings/admin");
  const card = page
    .getByRole("heading", { level: 2, name: "Invitations" })
    .locator("xpath=ancestor::section[1]");
  const issue = page.getByRole("button", { name: "Issue 7-day invitation" });
  await page.getByLabel("Recipient email").fill(email);
  await issue.click();
  await expect(card.getByRole("status")).toContainText("/accept-invitation?");
  const invitation = (await card.getByRole("status").textContent())?.match(
    /http:\/\/127\.0\.0\.1:3100\/accept-invitation\?email=[^&\s]+&token=[A-Za-z0-9_-]{43}/
  )?.[0];
  expect(invitation).toBeTruthy();

  const context = await browser.newContext();
  const member = await context.newPage();
  await member.goto(invitation!);
  await expect(member.locator("form[data-ready]")).toHaveAttribute("data-ready", "true");
  await member.getByLabel("Display name").fill("Synthetic member");
  await member.getByLabel("Password").fill(e2ePassword);
  await member.getByRole("button", { name: "Create invited account" }).click();
  const created = member.getByRole("status");
  await expect(created).toContainText("Account created. Confirm your email address");
  await expect(created).toContainText("Check your inbox. The link works for 24 hours.");

  // The right password, but the address isn't confirmed: the email can be sent again.
  await trySignIn(member, email, "E2E-a-wrong-password");
  await expect(member.getByText("Sign-in failed. Check your email and password.")).toBeVisible();
  const resend = member.getByRole("button", { name: "Send the verification email again" });
  await expect(resend).toHaveCount(0);
  await member.getByLabel("Password").fill(e2ePassword);
  await member.getByRole("button", { name: "Sign in" }).click();
  await expect(member.getByText("Confirm your email address first")).toBeVisible();
  await resend.click();
  await expect(member.getByRole("status")).toContainText(
    "Check your inbox. The link works for 24 hours."
  );
  await expect
    .poll(async () => {
      await member.goto(`/dev/mailbox?recipient=${encodeURIComponent(email)}`);
      return member.getByRole("article").count();
    })
    .toBe(2);
  await member.goto(await newestLink(member, email, /./));
  await expect(member).toHaveURL(/\/login\?verified=1$/);
  await signIn(member, email);

  // Withdrawing: the dialog says what happens; nothing changes until it is confirmed.
  await openPage(page, "/settings/admin");
  const user = page.getByTestId("admin-user").filter({ hasText: email });
  await expect(user).toContainText("Member · Admitted");
  await user.getByRole("button", { name: `Withdraw access: ${email}` }).click();
  const dialog = page.getByRole("dialog", { name: "Withdraw access?" });
  await expect(dialog).toContainText("They are signed out on every device.");
  await expect(dialog).toContainText("Their guest links stop working and stay revoked.");
  await expect(dialog).toContainText("Their vehicles, records and files stay as they are");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(user).toContainText("Member · Admitted");
  await user.getByRole("button", { name: `Withdraw access: ${email}` }).click();
  await dialog.getByRole("button", { name: "Withdraw access" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(user).toContainText("Member · Access withdrawn");
  // Never for the administrator's own account.
  await expect(
    page
      .getByTestId("admin-user")
      .filter({ hasText: accountEmail("m12g-admin", testInfo) })
      .getByRole("button")
  ).toHaveCount(0);

  await member.reload();
  await expect(member).toHaveURL(/\/login$/);
  await trySignIn(member, email, e2ePassword);
  await expect(member.getByText("Sign-in failed. Check your email and password.")).toBeVisible();

  // A new invitation for the address says what to do instead.
  await page.getByLabel("Recipient email").fill(email);
  await issue.click();
  await expect(
    page.getByText("This person already has an account; give access back in Administration.")
  ).toBeVisible();

  await user.getByRole("button", { name: `Give access back: ${email}` }).click();
  const back = page.getByRole("dialog", { name: "Give access back?" });
  await back.getByRole("button", { name: "Give access back" }).click();
  await expect(user).toContainText("Member · Admitted");
  await context.close();
});

test("a reset says how long the link works, and the new password works", async ({
  page
}, testInfo) => {
  test.setTimeout(LONG_FLOW_TIMEOUT);
  const email = accountEmail("m12g-admin", testInfo);
  await page.goto("/forgot-password");
  const form = page.locator("form[data-ready]");
  await expect(form).toHaveAttribute("data-ready", "true");
  const ask = page.getByRole("button", { name: "Request reset link" });

  // A limit and a missing connection have their own words.
  await page.getByLabel("Email").fill(email);
  await page.route("**/api/auth/request-password-reset", (route) =>
    route.fulfill({ status: 429, json: { message: "Too many requests." } })
  );
  await ask.click();
  await expect(page.getByText(/Too many attempts\./)).toBeVisible();
  await page.unroute("**/api/auth/request-password-reset");
  await page.route("**/api/auth/request-password-reset", (route) => route.abort());
  await ask.click();
  await expect(page.getByText("MBoard couldn't be reached.")).toBeVisible();
  await page.unroute("**/api/auth/request-password-reset");

  await ask.click();
  await expect(page.getByRole("status")).toContainText(
    "If this address has an account, an email is on its way. Check your inbox. The link works for one hour."
  );
  await expect
    .poll(async () => {
      await page.goto(`/dev/mailbox?recipient=${encodeURIComponent(email)}`);
      return page
        .getByRole("article")
        .filter({ hasText: /password/i })
        .count();
    })
    .toBeGreaterThan(0);
  await page.goto(await newestLink(page, email, /password/i));
  await expect(page).toHaveURL(/\/reset-password\?token=/);
  await expect(form).toHaveAttribute("data-ready", "true");
  await page.getByLabel("New password").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByRole("status")).toContainText("Password changed");
  await signIn(page, email, NEW_PASSWORD);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("no form can put a password into the address bar", async ({ page }) => {
    for (const [path, button] of [
      ["/login", "Sign in"],
      ["/forgot-password", "Request reset link"],
      [`/reset-password?token=${"a".repeat(24)}`, "Set new password"],
      [
        `/accept-invitation?email=nobody@example.invalid&token=${"a".repeat(43)}`,
        "Create invited account"
      ]
    ] as const) {
      await page.goto(path);
      const form = page.locator("form");
      await expect(form, path).toHaveAttribute("method", "post");
      await expect(form, path).toHaveAttribute("data-ready", "false");
      const submit = form.locator('button[type="submit"]');
      await expect(submit, path).toBeDisabled();
      await expect(submit.or(form.getByText(button)).first(), path).toBeVisible();
      const password = form.locator('input[type="password"]');
      if ((await password.count()) > 0) await password.fill(e2ePassword);
      // With its only button disabled, Enter submits nothing either.
      await form.locator("input:enabled").last().press("Enter");
      expect(page.url(), path).toBe(`http://127.0.0.1:3100${path}`);
    }
  });
});
