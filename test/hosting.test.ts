import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { KioskGate, seedShows, UsageCap } from "../src/server/hosting.ts";

let server: http.Server | null = null;
afterEach(() => server?.close());

async function serve(gate: KioskGate): Promise<string> {
  const app = express();
  app.get("/access", gate.page);
  app.post("/access", express.urlencoded({ extended: false }), gate.login);
  app.use(gate.guard);
  app.get("/", (_req, res) => res.send("kiosk"));
  app.get("/app.js", (_req, res) => res.send("js"));
  app.get("/api/show", (_req, res) => res.json({ ok: true }));
  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.get("/admin", (_req, res) => res.send("admin"));
  server = app.listen(0);
  await new Promise((r) => server!.once("listening", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const signIn = (base: string, code: string) =>
  fetch(`${base}/access`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, next: "/" }),
  });

describe("kiosk access code", () => {
  it("is off without KIOSK_ACCESS_CODE", async () => {
    const base = await serve(new KioskGate(undefined));
    expect((await fetch(`${base}/`)).status).toBe(200);
  });

  it("sends visitors to the code page, and lets them in with the right code", async () => {
    const base = await serve(new KioskGate("booth-code-1, other-code-2"));
    const page = await fetch(`${base}/`, { redirect: "manual" });
    expect(page.status).toBe(302);
    expect(page.headers.get("location")).toBe("/access?next=%2F");
    expect((await fetch(`${base}/api/show`)).status).toBe(401);
    // Open: scripts, health check and the admin page (it has its own password).
    expect((await fetch(`${base}/app.js`)).status).toBe(200);
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    expect((await fetch(`${base}/admin`)).status).toBe(200);

    expect((await signIn(base, "wrong-code")).status).toBe(401);
    const ok = await signIn(base, "other-code-2");
    expect(ok.status).toBe(303);
    const cookie = ok.headers.get("set-cookie")!.split(";")[0];
    expect((await fetch(`${base}/api/show`, { headers: { cookie } })).status).toBe(200);
    expect((await fetch(`${base}/api/show`, { headers: { cookie: "ava_access=99999999999999.forged" } })).status).toBe(401);
  });

  it("forgets browsers once the code changes or the cookie expires", () => {
    let now = 1_000_000;
    const gate = new KioskGate("booth-code-1", 1, () => now);
    const res = { headers: {} as Record<string, string> };
    // Build a valid cookie the way login does, by signing in through a fake request.
    const fake = {
      ip: "1.2.3.4",
      body: { code: "booth-code-1", next: "/" },
      secure: false,
      get: () => undefined,
    } as unknown as express.Request;
    const response = {
      setHeader: (k: string, v: string) => (res.headers[k.toLowerCase()] = v),
      redirect: () => {},
    } as unknown as express.Response;
    gate.login(fake, response);
    const cookie = res.headers["set-cookie"].split(";")[0];
    const req = { headers: { cookie } } as http.IncomingMessage;
    expect(gate.allowed(req)).toBe(true);
    expect(new KioskGate("a-new-code-9", 1, () => now).allowed(req)).toBe(false);
    now += 2 * 24 * 60 * 60_000;
    expect(gate.allowed(req)).toBe(false);
  });

  it("locks an address out after ten wrong codes", async () => {
    const base = await serve(new KioskGate("booth-code-1"));
    for (let i = 0; i < 10; i++) await signIn(base, "nope-nope");
    expect((await signIn(base, "booth-code-1")).status).toBe(429);
  });

  it("refuses codes that are too short to sign in with", () => {
    const gate = new KioskGate("short");
    expect(gate.enabled).toBe(true);
    expect(gate.problem).toMatch(/at least 8/);
  });
});

describe("daily usage cap", () => {
  it("stops visits and questions at the limit and starts again the next day", () => {
    let now = Date.parse("2026-12-02T10:00:00Z");
    const cap = new UsageCap(null, { visitsPerDay: 2, turnsPerDay: 3 }, "UTC", () => now);
    expect([cap.startVisit(), cap.startVisit(), cap.startVisit()]).toEqual([true, true, false]);
    expect([cap.turn(), cap.turn(), cap.turn(), cap.turn()]).toEqual([true, true, true, false]);
    expect(cap.counts()).toMatchObject({ day: "2026-12-02", visits: 2, turns: 3, refused: 2 });
    now += 24 * 60 * 60_000;
    expect(cap.startVisit()).toBe(true);
  });

  it("keeps today's counts across a restart", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "usage-")), "usage.json");
    const now = () => Date.parse("2026-12-02T10:00:00Z");
    const first = new UsageCap(file, { visitsPerDay: 2 }, "UTC", now);
    first.startVisit();
    first.startVisit();
    expect(new UsageCap(file, { visitsPerDay: 2 }, "UTC", now).startVisit()).toBe(false);
  });

  it("is off with no limits", () => {
    const cap = new UsageCap(null, {});
    expect(cap.enabled).toBe(false);
    for (let i = 0; i < 100; i++) expect(cap.startVisit()).toBe(true);
  });
});

describe("profiles on a persistent disk", () => {
  it("copies in new profiles once and never overwrites one already there", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shows-"));
    const from = path.join(tmp, "repo");
    const to = path.join(tmp, "disk");
    for (const name of ["demo", "demo-phone"]) {
      fs.mkdirSync(path.join(from, name), { recursive: true });
      fs.writeFileSync(path.join(from, name, "show.json"), `{"from":"repo"}`);
    }
    fs.mkdirSync(path.join(to, "demo"), { recursive: true });
    fs.writeFileSync(path.join(to, "demo", "show.json"), `{"edited":"on admin page"}`);

    expect(seedShows(from, to)).toEqual(["demo-phone"]);
    expect(fs.readFileSync(path.join(to, "demo", "show.json"), "utf8")).toContain("admin page");
    expect(fs.readFileSync(path.join(to, "demo-phone", "show.json"), "utf8")).toContain("repo");
    expect(seedShows(from, to)).toEqual([]);
  });
});
