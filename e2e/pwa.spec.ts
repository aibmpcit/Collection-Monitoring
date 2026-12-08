import { expect, test } from "./helpers";

// The app can be installed on phones (Add to Home Screen). The service worker itself only runs in the
// built app, so here we check that everything a phone needs to install it is in place.
test("the app has what a phone needs to install it", async ({ page, request }) => {
  await page.goto("/login");
  const manifestHref = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(manifestHref).toBeTruthy();
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute("content", "yes");
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);

  const manifestUrl = new URL(manifestHref!, page.url());
  const manifest = await (await request.get(manifestUrl.href)).json();
  expect(manifest).toMatchObject({ name: "Collection Monitoring", short_name: "Collections", display: "standalone", start_url: "." });
  expect(manifest.icons.map((icon: { sizes: string; purpose: string }) => `${icon.sizes} ${icon.purpose}`))
    .toEqual(expect.arrayContaining(["192x192 any", "512x512 any", "512x512 maskable"]));
  for (const icon of manifest.icons as Array<{ src: string }>) {
    const response = await request.get(new URL(icon.src, manifestUrl).href);
    expect(response.status(), icon.src).toBe(200);
    expect(response.headers()["content-type"], icon.src).toContain("image/png");
  }

  const worker = await request.get(new URL("sw.js", manifestUrl).href);
  expect(worker.status()).toBe(200);
  // The service worker must never store API answers (member and payment data) on the phone.
  expect(await worker.text()).toContain("never touch API calls");
});
