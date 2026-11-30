import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { AdminAuth, passwordProblem } from "../src/server/adminAuth.ts";

const STRONG = "k7#Vq9-pLm2!xRz4Tw";

let server: http.Server | null = null;
afterEach(() => server?.close());

async function serve(auth: AdminAuth): Promise<string> {
  const app = express();
  app.use(express.json());
  app.post("/api/admin/login", auth.login);
  app.post("/api/admin/logout", auth.logout);
  app.get("/api/admin/session", auth.session);
  app.use("/api/admin", auth.require);
  app.get("/api/admin/state", (_req, res) => res.json({ ok: true }));
  app.post("/api/admin/active", (_req, res) => res.json({ ok: true }));
  server = app.listen(0);
  await new Promise((r) => server!.once("listening", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin`;
}

const login = (base: string, password: string) =>
  fetch(`${base}/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });

describe("admin password strength", () => {
  it("refuses short, simple and common passwords", () => {
    expect(passwordProblem("short1!A")).toMatch(/at least 16/);
    expect(passwordProblem("alllowercaseletters")).toMatch(/three of/);
    expect(passwordProblem("aaaaaaaaAAAAAAAA1111")).toMatch(/different characters/);
    expect(passwordProblem("Password12345678!")).toMatch(/common word/);
    expect(passwordProblem("op://Booth/Ava admin/password")).toMatch(/op run/);
  });

  it("accepts a generated password or a long passphrase", () => {
    expect(passwordProblem(STRONG)).toBeNull();
    expect(passwordProblem("correct-horse-battery-staple-booth")).toBeNull();
  });

  it("keeps the admin page off when the password is weak", async () => {
    const base = await serve(new AdminAuth("hunter2"));
    const res = await login(base, "hunter2");
    expect(res.status).toBe(503);
  });
});

describe("admin sessions", () => {
  it("signs in with a secure cookie and needs the CSRF token for changes", async () => {
    const base = await serve(new AdminAuth(STRONG));
    expect((await fetch(`${base}/state`)).status).toBe(401);
    const res = await login(base, STRONG);
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    const { csrfToken } = (await res.json()) as { csrfToken: string };
    const session = cookie.split(";")[0];
    expect((await fetch(`${base}/state`, { headers: { cookie: session } })).status).toBe(200);
    expect((await fetch(`${base}/active`, { method: "POST", headers: { cookie: session } })).status).toBe(403);
    const forged = await fetch(`${base}/active`, {
      method: "POST",
      headers: { cookie: session, "x-csrf-token": csrfToken, origin: "https://evil.example" },
    });
    expect(forged.status).toBe(403);
    const ok = await fetch(`${base}/active`, { method: "POST", headers: { cookie: session, "x-csrf-token": csrfToken } });
    expect(ok.status).toBe(200);
    await fetch(`${base}/logout`, { method: "POST", headers: { cookie: session } });
    expect((await fetch(`${base}/state`, { headers: { cookie: session } })).status).toBe(401);
  });

  it("ends a session after 30 minutes idle", async () => {
    let now = 1_000_000;
    const base = await serve(new AdminAuth(STRONG, () => now));
    const session = (await login(base, STRONG)).headers.get("set-cookie")!.split(";")[0];
    now += 31 * 60_000;
    expect((await fetch(`${base}/state`, { headers: { cookie: session } })).status).toBe(401);
  });

  it("locks an address out after five wrong passwords, even for the right one", async () => {
    const base = await serve(new AdminAuth(STRONG));
    for (let i = 0; i < 5; i++) expect((await login(base, "wrong-password-guess")).status).toBe(401);
    expect((await login(base, STRONG)).status).toBe(429);
  });
});
