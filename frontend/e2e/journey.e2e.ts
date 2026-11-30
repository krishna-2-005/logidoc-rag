import path from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test, type Page } from "@playwright/test"

// One journey through the built application in a real browser, on synthetic data: sign-in and roles,
// upload, the audit, exceptions, risk, reports with their downloads, navigation. The accounts and the
// documents come from scripts/e2e_server.py.

const PASSWORD = "browser-test-passphrase"
const INCOMING = path.join(path.dirname(fileURLToPath(import.meta.url)), ".incoming")
const NEW_SHIPMENT = "SHJ-2026-101"

const menu = (page: Page) => page.getByRole("navigation", { name: "Main" })

/** Signs in; with the right password it returns once the application is shown (the session exists). */
async function signIn(page: Page, user: string, password = PASSWORD) {
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "Sign in to LogiDoc", exact: true })).toBeVisible()
  await page.getByLabel("User name").fill(user)
  await page.getByLabel("Password").fill(password)
  await page.getByRole("button", { name: "Sign in" }).click()

  if (password === PASSWORD) await expect(menu(page)).toBeVisible()
}

test.describe.configure({ mode: "serial" })

test("a wrong password is refused and a right one opens the overview", async ({ page }) => {
  await signIn(page, "alice", "not the password")
  await expect(page.getByRole("alert")).toBeVisible()
  await expect(page.getByRole("heading", { name: "Sign in to LogiDoc", exact: true })).toBeVisible()

  await signIn(page, "alice")
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible()
  await expect(menu(page).getByRole("link", { name: "Exception Center" })).toBeVisible()
})

test("signing out ends the session: a data page asks to sign in again", async ({ page }) => {
  await signIn(page, "alice")
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Sign out" }).click()
  await expect(page.getByRole("heading", { name: "Sign in to LogiDoc", exact: true })).toBeVisible()

  await page.goto("/shipments")
  await expect(page.getByRole("heading", { name: "Sign in to LogiDoc", exact: true })).toBeVisible()
  expect((await page.request.get("/api/shipments")).status()).toBe(401)
})

test("a reviewer sees no administrator pages and is refused their data", async ({ page }) => {
  await signIn(page, "bob")
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible()

  await expect(menu(page).getByRole("link", { name: "Reports" })).toBeVisible()
  for (const name of ["Webhooks", "Scheduled Jobs", "TMS / ERP", "Correction Approvals"]) {
    await expect(menu(page).getByRole("link", { name })).toHaveCount(0)
  }

  expect((await page.request.get("/api/admin/users")).status()).toBe(403)
  expect((await page.request.get("/api/integrations/webhooks")).status()).toBe(403)
})

test("an administrator uploads four PDFs and the shipment appears", async ({ page }) => {
  await signIn(page, "alice")
  await page.goto("/shipments")
  await expect(page.getByRole("heading", { name: "Shipment Explorer", exact: true })).toBeVisible()
  await expect(page.getByText("SHJ-2026-001").first()).toBeVisible()
  await expect(page.getByText(NEW_SHIPMENT)).toHaveCount(0)

  await page.goto("/documents")
  await page.getByRole("tab", { name: /Ingestion/ }).click()
  await page.locator("#upload-files").setInputFiles(
    ["BOL", "POD", "INVOICE", "RATE_CONFIRMATION"].map((kind) => path.join(INCOMING, `${kind}_${NEW_SHIPMENT}.pdf`)),
  )
  await expect(page.getByText("4 files selected")).toBeVisible()
  await page.getByRole("button", { name: "Process documents" }).click()
  await expect(page.getByText(/4 files selected/)).toHaveCount(0, { timeout: 60_000 })

  await page.goto("/shipments")
  await expect(page.getByText(NEW_SHIPMENT).first()).toBeVisible()
})

test("the freight audit shows the charge billed above its contract", async ({ page }) => {
  await signIn(page, "alice")
  await page.goto(`/freight-audit/${NEW_SHIPMENT}`)

  await expect(page.getByRole("heading", { name: "Freight Audit", exact: true })).toBeVisible()
  await expect(page.getByText(/Fuel surcharge/i).first()).toBeVisible()
})

test("the exception center lists what the audit flagged", async ({ page }) => {
  await signIn(page, "bob")
  await page.goto("/exceptions")

  await expect(page.getByRole("heading", { name: "Exception Center", exact: true })).toBeVisible()
  await expect(page.getByText(NEW_SHIPMENT).first()).toBeVisible()
})

test("the risk page scores the shipments", async ({ page }) => {
  await signIn(page, "bob")
  await page.goto("/risk")

  await expect(page.getByRole("heading", { name: "Shipment risk", exact: true })).toBeVisible()
  await expect(page.getByText(NEW_SHIPMENT).first()).toBeVisible()
})

test("a report downloads as CSV and PDF", async ({ page }) => {
  await signIn(page, "bob")
  await page.goto("/reports")
  await expect(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible()

  for (const [button, extension] of [["Download CSV", ".csv"], ["Download PDF", ".pdf"]] as const) {
    const waiting = page.waitForEvent("download")
    await page.getByRole("button", { name: button }).first().click()
    const download = await waiting
    expect(download.suggestedFilename().endsWith(extension)).toBe(true)
    expect(await download.failure()).toBeNull()
  }
})

test("deep links open directly, the menu navigates and an unknown address returns to the overview", async ({ page }) => {
  await signIn(page, "alice")
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible()

  await page.goto("/invoices")
  await expect(page.getByRole("heading", { name: "Invoice Register", exact: true })).toBeVisible()

  await menu(page).getByRole("link", { name: "Shipment Explorer" }).click()
  await expect(page.getByRole("heading", { name: "Shipment Explorer", exact: true })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole("heading", { name: "Invoice Register", exact: true })).toBeVisible()

  await page.goto("/no-such-page")
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible()

  await page.goto("/settings")
  await expect(page.getByText("Release", { exact: true })).toBeVisible()
})
