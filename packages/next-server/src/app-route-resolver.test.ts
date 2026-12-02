import { describe, it, expect, beforeEach } from "vitest";
import { VfsBus } from "@bolojs/fs";
import { resolveAppRoute, resolveAppRouteHandler } from "./app-route-resolver.js";

describe("resolveAppRoute", () => {
  let vfs: VfsBus;

  beforeEach(async () => {
    vfs = new VfsBus();
    await vfs.mkdir("/project/app/(marketing)/about", { recursive: true });
    await vfs.mkdir("/project/app/blog/[id]", { recursive: true });
    await vfs.mkdir("/project/app/docs/[...slug]", { recursive: true });
    await vfs.writeFile("/project/app/layout.tsx", "export default function RootLayout() {}");
    await vfs.writeFile("/project/app/page.tsx", "export default function Home() {}");
    await vfs.writeFile(
      "/project/app/(marketing)/layout.tsx",
      "export default function Layout() {}",
    );
    await vfs.writeFile(
      "/project/app/(marketing)/about/page.tsx",
      "export default function About() {}",
    );
    await vfs.writeFile("/project/app/blog/[id]/page.tsx", "export default function Post() {}");
    await vfs.writeFile(
      "/project/app/docs/[...slug]/page.tsx",
      "export default function Docs() {}",
    );
  });

  it("resolves the root page and root layout", async () => {
    const route = await resolveAppRoute(vfs, "/project", "/");
    expect(route?.page).toBe("/project/app/page.tsx");
    expect(route?.layouts).toEqual(["/project/app/layout.tsx"]);
  });

  it("resolves static pages inside transparent route groups with nested layouts", async () => {
    const route = await resolveAppRoute(vfs, "/project", "/about");
    expect(route?.page).toBe("/project/app/(marketing)/about/page.tsx");
    expect(route?.layouts).toEqual([
      "/project/app/layout.tsx",
      "/project/app/(marketing)/layout.tsx",
    ]);
  });

  it("resolves dynamic segments and collects params", async () => {
    const route = await resolveAppRoute(vfs, "/project", "/blog/42");
    expect(route?.page).toBe("/project/app/blog/[id]/page.tsx");
    expect(route?.params).toEqual({ id: "42" });
  });

  it("resolves catch-all segments as arrays", async () => {
    const route = await resolveAppRoute(vfs, "/project", "/docs/a/b");
    expect(route?.page).toBe("/project/app/docs/[...slug]/page.tsx");
    expect(route?.params).toEqual({ slug: ["a", "b"] });
  });

  it("resolves optional catch-all routes at their parent path", async () => {
    await vfs.mkdir("/project/app/shop/[[...slug]]", { recursive: true });
    await vfs.writeFile(
      "/project/app/shop/[[...slug]]/page.tsx",
      "export default function Shop() {}",
    );
    const route = await resolveAppRoute(vfs, "/project", "/shop");
    expect(route?.page).toBe("/project/app/shop/[[...slug]]/page.tsx");
    expect(route?.params).toEqual({});
  });

  it("resolves app route handlers inside dynamic route groups", async () => {
    await vfs.mkdir("/project/app/(api)/echo/[id]", { recursive: true });
    await vfs.writeFile("/project/app/(api)/echo/[id]/route.ts", "export async function GET() {}");
    const match = await resolveAppRouteHandler(vfs, "/project", "/echo/42");
    expect(match?.filePath).toBe("/project/app/(api)/echo/[id]/route.ts");
    expect(match?.params).toEqual({ id: "42" });
  });

  it("returns null when no app route matches", async () => {
    expect(await resolveAppRoute(vfs, "/project", "/missing")).toBeNull();
    expect(await resolveAppRoute(vfs, "/elsewhere", "/")).toBeNull();
  });
});
