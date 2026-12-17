// Uji integrasi RLRadius dengan server tiruan yang memverifikasi HMAC.
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { startServer } from "./helpers.js";

const API_KEY = "test-api-key";
const SECRET = "test-secret-key";
const PHONES = {
  "081234567001": { id: 9001, name: "Asep Sunandar", address: "Jl. Uji 1", latlong: "-6.83,108.24", package: "Home Gold", isolir: false },
  "081234567002": { id: 9002, name: "Rina Uji", address: "Jl. Uji 2", latlong: "-6.84,108.23", package: "Home Silver", isolir: true },
  "081200000009": { id: 9009, name: "Pelanggan Baru", address: "Jl. Baru 9", latlong: "-6.81,108.21", package: "Home Platinum", isolir: false },
};

async function hmacHex(secret, data) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

function startMock() {
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req, server) {
      const url = new URL(req.url);
      const body = await req.text();

      const ts = req.headers.get("x-timestamp") || "";
      const nonce = req.headers.get("x-nonce") || "";
      const key = req.headers.get("x-api-key") || "";
      const sig = req.headers.get("x-signature") || "";
      const expectSig = await hmacHex(SECRET, `${ts}.${nonce}.${key}.${body}`);
      if (key !== API_KEY || sig !== expectSig) {
        return Response.json({ status: false, code: 401, message: "Signature tidak valid", data: null });
      }

      if (url.pathname === "/rest/v1/client/login" && req.method === "POST") {
        const { phone } = JSON.parse(body || "{}");
        const c = PHONES[phone];
        if (!c) return Response.json({ status: false, code: 404, message: "Nomor tidak terdaftar", data: null });
        return Response.json({
          status: true, code: 200, message: "ok",
          data: { token: `tok-${phone}`, pelanggan: { id: c.id, namapelanggan: c.name } },
        });
      }

      const auth = req.headers.get("authorization") || "";
      if (!auth.startsWith("Bearer tok-")) {
        return Response.json({ status: false, code: 401, message: "Token tidak valid", data: null });
      }
      const phone = auth.slice("Bearer tok-".length);
      const c = PHONES[phone];
      if (!c) return Response.json({ status: false, code: 401, message: "Token tidak valid", data: null });

      if (url.pathname === "/rest/v1/client/dashboard") {
        return Response.json({
          status: true, code: 200, message: "ok",
          data: { layanans: [{ nolayanan: `NOL-${c.id}`, namaprofile: c.package, harga: 250000 }] },
        });
      }
      if (url.pathname.startsWith("/rest/v1/client/layanan/")) {
        return Response.json({
          status: true, code: 200, message: "ok",
          data: {
            username: `user${c.id}`, alamatpemasangan: c.address, latlong: c.latlong,
            tgldaftar: "2024-03-01", tglisolir: c.isolir ? "2024-06-01" : "2099-01-01",
            lastipaddress: "10.20.0.9", online: !c.isolir,
          },
        });
      }
      return Response.json({ status: false, code: 404, message: "Tidak ada", data: null });
    },
  });
}

let s;
let mock;
let base;

beforeAll(async () => {
  mock = startMock();
  base = `http://127.0.0.1:${mock.port}`;
  s = await startServer();
  await s.login();
});
afterAll(() => { s?.stop(); mock?.stop(true); });

async function configure(patch = {}) {
  return s.api("PATCH", "/api/settings", {
    prometheus_url: "",
    rlradius_base: base,
    rlradius_api_key: API_KEY,
    rlradius_secret_key: SECRET,
    ...patch,
  });
}

describe("integrasi RLRadius", () => {
  test("kredensial tersimpan tapi tidak bocor ke GET /settings", async () => {
    const r = await configure();
    expect(r.status).toBe(200);

    const st = await s.api("GET", "/api/settings");
    expect(st.status).toBe(200);
    expect(st.data.settings.rlradius_api_key).toBeUndefined();
    expect(st.data.settings.rlradius_secret_key).toBeUndefined();
    expect(st.data.settings.rlradius_api_key_set).toBe(true);
    expect(st.data.settings.rlradius_secret_key_set).toBe(true);
    expect(st.data.integrations.rlradius).toBe(true);

    const status = await s.api("GET", "/api/rlradius/status");
    expect(status.status).toBe(200);
    expect(status.data.configured).toBe(true);
    expect(status.data.api_key_set).toBe(true);
  });

  test("preview manual tidak menulis apa pun", async () => {
    const r = await s.api("POST", "/api/rlradius/preview", { scope: "manual", phones: ["081200000009"] });
    expect(r.status).toBe(200);
    expect(r.data.summary.create).toBe(1);
    const row = r.data.results[0];
    expect(row.phone).toBe("081200000009");
    expect(row.rl.name).toBe("Pelanggan Baru");
    expect(row.rl.package).toBe("Home Platinum");

    const check = await s.api("GET", "/api/customers?q=Pelanggan Baru");
    expect(check.data.items.length).toBe(0);
  });

  test("sync manual membuat pelanggan baru dan menautkan id RLRadius", async () => {
    const r = await s.api("POST", "/api/rlradius/sync", { scope: "manual", phones: ["081200000009"] });
    expect(r.status).toBe(200);
    expect(r.data.summary.create).toBe(1);
    expect(r.data.summary.error).toBe(0);

    const list = await s.api("GET", "/api/customers?q=RLR-9009");
    const cust = list.data.items[0];
    expect(cust).toBeDefined();
    expect(cust.name).toBe("Pelanggan Baru");
    expect(cust.rlradius_id).toBe("9009");
    expect(cust.package_name).toBe("Home Platinum");
    expect(cust.status).toBe("active");
    expect(cust.phone.replace(/\D/g, "")).toContain("81200000009");

    const again = await s.api("POST", "/api/rlradius/sync", { scope: "manual", phones: ["081200000009"] });
    expect(again.data.summary.create).toBe(0);
    expect(again.data.summary.update + again.data.summary.skip).toBe(1);
  });

  test("sync scope unlinked memperbarui pelanggan seed (status isolir)", async () => {
    const r = await s.api("POST", "/api/rlradius/sync", { scope: "unlinked" });
    expect(r.status).toBe(200);
    expect(r.data.summary.total).toBeGreaterThanOrEqual(2);
    expect(r.data.summary.error).toBe(0);

    const list = await s.api("GET", "/api/customers?q=CUST-002");
    const cust = list.data.items[0];
    expect(cust.rlradius_id).toBe("9002");
    expect(cust.package_name).toBe("Home Silver");
    expect(cust.status).toBe("isolated");
    expect(cust.lat).toBeCloseTo(-6.84, 2);

    const cust1 = (await s.api("GET", "/api/customers?q=CUST-001")).data.items[0];
    expect(cust1.rlradius_id).toBe("9001");
    expect(cust1.status).toBe("active");
  });

  test("nomor tak dikenal dilaporkan sebagai error, bukan 500", async () => {
    const r = await s.api("POST", "/api/rlradius/preview", { scope: "manual", phones: ["081299999999"] });
    expect(r.status).toBe(200);
    expect(r.data.summary.error).toBe(1);
    expect(r.data.results[0].action).toBe("error");
    expect(r.data.warnings.length).toBeGreaterThan(0);
  });

  test("kredensial salah tidak membocorkan rahasia dan tetap terlaporkan", async () => {
    await configure({ rlradius_secret_key: "salah" });
    const r = await s.api("POST", "/api/rlradius/preview", { scope: "manual", phones: ["081234567001"] });
    expect(r.status).toBe(200);
    expect(r.data.results[0].action).toBe("error");
    expect(JSON.stringify(r.data)).not.toContain("salah");
    await configure();
  });

  test("scope manual wajib berisi nomor", async () => {
    const r = await s.api("POST", "/api/rlradius/preview", { scope: "manual", phones: [] });
    expect(r.status).toBe(400);
  });

  test("belum dikonfigurasi menghasilkan 400 yang jelas", async () => {
    await s.api("PATCH", "/api/settings", { rlradius_base: "" });
    const r = await s.api("POST", "/api/rlradius/preview", { scope: "unlinked" });
    expect(r.status).toBe(400);
    expect(r.data.error.message).toContain("belum dikonfigurasi");
    await configure();
  });

  test("pelanggan tertaut dapat dicari lewat /api/rlradius/customers", async () => {
    const r = await s.api("GET", "/api/rlradius/customers?q=9002");
    expect(r.status).toBe(200);
    expect(r.data.items.length).toBeGreaterThanOrEqual(1);
    expect(r.data.items[0].rlradius_id).toBe("9002");
  });
});
