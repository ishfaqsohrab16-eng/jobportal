import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { Express } from "express";

let mongo: MongoMemoryServer;
let app: Express;
let admin: ReturnType<typeof request.agent>;
let candidate: ReturnType<typeof request.agent>;

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const opportunity = (over: Record<string, unknown> = {}) => ({
  type: "job",
  title: "Backend Engineer",
  isITRelated: true,
  field: "Software Development",
  description: "Build and run the APIs behind our products for customers in Pakistan.",
  requirements: ["Node.js", "MongoDB"],
  skills: ["Node.js", "TypeScript"],
  education: "Bachelor's (16 years)",
  qualification: "BS CS",
  experienceMinYears: 2,
  experienceMaxYears: 5,
  gender: "any",
  ageMin: 22,
  ageMax: 40,
  city: "Quetta",
  workMode: "onsite",
  employmentType: "full_time",
  positions: 3,
  salaryMin: 150000,
  salaryMax: 250000,
  contractDuration: "Permanent",
  benefits: ["Health insurance"],
  deadline: day(10),
  status: "open",
  ...over,
});

beforeAll(async () => {
  const { useSharedMongoBinaryCache } = await import("../src/lib/mongoBinary");
  useSharedMongoBinaryCache();
  mongo = await MongoMemoryServer.create();
  process.env.UPLOAD_DIR = "./.data/test-uploads";
  const { connectDb } = await import("../src/db");
  await connectDb(mongo.getUri("jobs_test"));
  const { createApp } = await import("../src/app");
  const { UserModel } = await import("../src/models");
  app = createApp();

  await UserModel.create({ name: "Admin", email: "admin@test.pk", role: "admin", passwordHash: await bcrypt.hash("Admin12345", 4) });
  admin = request.agent(app);
  await admin.post("/api/auth/login").send({ email: "admin@test.pk", password: "Admin12345" }).expect(200);

  candidate = request.agent(app);
});

afterAll(async () => {
  const { disconnectDb } = await import("../src/db");
  await disconnectDb();
  await mongo?.stop();
});

describe("auth", () => {
  it("registers, reads the session and rejects bad logins", async () => {
    const res = await candidate
      .post("/api/auth/register")
      .send({ name: "Ayesha Baloch", email: "Ayesha@Test.pk", password: "Secret123", phone: "03001234567" })
      .expect(201);
    expect(res.body.user.email).toBe("ayesha@test.pk");
    expect(res.headers["set-cookie"]?.[0]).toMatch(/HttpOnly/);

    const me = await candidate.get("/api/auth/me").expect(200);
    expect(me.body.user.role).toBe("candidate");

    await request(app).post("/api/auth/login").send({ email: "ayesha@test.pk", password: "wrong-pass1" }).expect(401);
    await request(app).get("/api/admin/overview").expect(401);
    await candidate.get("/api/admin/overview").expect(403);
  });

  it("validates input with field errors", async () => {
    const res = await request(app).post("/api/auth/register").send({ name: "A", email: "nope", password: "short" }).expect(400);
    expect(Object.keys(res.body.error.fields)).toEqual(expect.arrayContaining(["name", "email", "password"]));
  });
});

describe("admin + public listings", () => {
  it("creates DigiBizz opportunities and ignores any other publisher", async () => {
    // Organization management does not exist: the portal is DigiBizz-only.
    await admin.get("/api/admin/organizations").expect(404);
    await admin.post("/api/admin/organizations").send({ name: "Other Co", category: "private" }).expect(404);
    await request(app).get("/api/organizations").expect(404);

    // Publisher, category and external apply links cannot be injected.
    const created = await admin
      .post("/api/admin/opportunities")
      .send(opportunity({ organizationId: "6ab63a17c990d65007264715", category: "private", externalApplyUrl: "https://evil.example" }))
      .expect(201);
    expect(created.body.organization.name).toBe("DigiBizz Balochistan");
    expect(created.body.category).toBe("government");
    expect(created.body.externalApplyUrl).toBeUndefined();
    await admin.post("/api/admin/opportunities").send(opportunity({ title: "Receptionist", isITRelated: false, field: "Administration" })).expect(201);
    await admin.post("/api/admin/opportunities").send(opportunity({ title: "Hidden Draft Role", status: "draft" })).expect(201);
    await admin.post("/api/admin/opportunities").send(opportunity({ title: "Old Role", deadline: day(-3) })).expect(201);
    await admin
      .post("/api/admin/opportunities")
      .send(opportunity({ type: "internship", title: "Web Intern", duration: "3 months", eligibility: "Final year students", employmentType: null }))
      .expect(201);
    await admin
      .post("/api/admin/opportunities")
      .send(opportunity({ type: "training", title: "Freelancing Bootcamp", duration: "4 weeks", fee: 0, employmentType: null }))
      .expect(201);
    await admin
      .post("/api/admin/opportunities")
      .send(opportunity({ type: "program", title: "Full-Stack Web Course", duration: "6 months", eligibility: "Age 18-35, intermediate or above", fee: 0, employmentType: null }))
      .expect(201);
  });

  it("rejects inconsistent ranges", async () => {
    const res = await admin.post("/api/admin/opportunities").send(opportunity({ salaryMin: 300000, salaryMax: 100000 })).expect(400);
    expect(res.body.error.fields.salaryMax).toBeTruthy();
  });

  it("lists only live opportunities publicly", async () => {
    const res = await request(app).get("/api/opportunities?type=job").expect(200);
    const titles = res.body.items.map((o: { title: string }) => o.title);
    expect(titles).toEqual(expect.arrayContaining(["Backend Engineer", "Receptionist"]));
    expect(titles).not.toContain("Hidden Draft Role");
    expect(titles).not.toContain("Old Role");

    const search = await request(app).get("/api/opportunities?q=typescript").expect(200);
    expect(search.body.items.every((o: { skills: string[] }) => o.skills.includes("TypeScript"))).toBe(true);
  });

  it("hides drafts from the public detail page but shows expired ones as expired", async () => {
    const list = await admin.get("/api/admin/opportunities?status=draft").expect(200);
    await request(app).get(`/api/opportunities/${list.body.items[0].slug}`).expect(404);

    const old = await admin.get("/api/admin/opportunities?q=Old%20Role").expect(200);
    const detail = await request(app).get(`/api/opportunities/${old.body.items[0].slug}`).expect(200);
    expect(detail.body.publicStatus).toBe("expired");
  });
});

describe("applying", () => {
  it("requires a resume, then accepts one application per opportunity", async () => {
    const list = await request(app).get("/api/opportunities?q=Backend").expect(200);
    const job = list.body.items[0];

    const noResume = await candidate.post(`/api/me/applications/${job.id}`).send({ phone: "03001234567" }).expect(400);
    expect(noResume.body.error.fields.resume).toBeTruthy();

    await candidate
      .put("/api/me/resume")
      .attach("resume", Buffer.from("%PDF-1.4 test"), { filename: "cv.pdf", contentType: "application/pdf" })
      .expect(200);
    await candidate
      .put("/api/me/resume")
      .attach("resume", Buffer.from("MZ"), { filename: "evil.exe", contentType: "application/x-msdownload" })
      .expect(400);

    const applied = await candidate
      .post(`/api/me/applications/${job.id}`)
      .send({ phone: "03001234567", coverLetter: "Hello", source: "industechconnect" })
      .expect(201);
    expect(applied.body.status).toBe("submitted");
    expect(applied.body.source).toBe("industechconnect");

    await candidate.post(`/api/me/applications/${job.id}`).send({ phone: "03001234567" }).expect(409);

    const detail = await candidate.get(`/api/opportunities/${job.slug}`).expect(200);
    expect(detail.body.viewer.applicationStatus).toBe("submitted");

    const apps = await admin.get(`/api/admin/applications?opportunity=${job.id}`).expect(200);
    expect(apps.body.total).toBe(1);
    const updated = await admin.patch(`/api/admin/applications/${apps.body.items[0].id}/status`).send({ status: "shortlisted" }).expect(200);
    expect(updated.body.history.map((h: { status: string }) => h.status)).toEqual(["submitted", "shortlisted"]);
    await admin.get(`/api/admin/applications/${apps.body.items[0].id}/resume`).expect(200);
  });
});

describe("application filters and exports", () => {
  const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
    const stream = res as unknown as NodeJS.ReadableStream;
    const chunks: Buffer[] = [];
    stream.on("data", (c: Buffer) => chunks.push(c));
    stream.on("end", () => cb(null, Buffer.concat(chunks)));
  };

  it("filters by type, status, resume, dates and search", async () => {
    const today = day(0);
    const ok = async (qs: string) => (await admin.get(`/api/admin/applications?${qs}`).expect(200)).body.total;
    expect(await ok("type=job")).toBe(1);
    expect(await ok("type=training")).toBe(0);
    expect(await ok("status=shortlisted,interview")).toBe(1);
    expect(await ok("status=hired")).toBe(0);
    expect(await ok("resume=yes")).toBe(1);
    expect(await ok("resume=no")).toBe(0);
    expect(await ok(`from=${today}&to=${today}`)).toBe(1);
    expect(await ok(`to=${day(-2)}`)).toBe(0);
    expect(await ok("q=ayesha&sort=name")).toBe(1);
    expect(await ok("q=nobody-here")).toBe(0);
    expect(await ok("source=industechconnect")).toBe(1);
    await admin.get("/api/admin/applications?status=bogus").expect(400);

    const facets = await admin.get("/api/admin/applications/facets").expect(200);
    expect(facets.body.sources).toContain("industechconnect");
    expect(facets.body.opportunities[0].title).toBe("Backend Engineer");
  });

  it("exports Excel, CSV and a resume ZIP for the current filters", async () => {
    const xlsx = await admin.get("/api/admin/applications/export?type=job").buffer(true).parse(binary).expect(200);
    expect(xlsx.headers["content-type"]).toContain("spreadsheetml");
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe("PK");

    const csv = await admin.get("/api/admin/applications/export?format=csv").expect(200);
    expect(csv.text).toContain("Ayesha Baloch");
    expect(csv.text).toContain("Backend Engineer");

    const zip = await admin.get("/api/admin/applications/resumes.zip").buffer(true).parse(binary).expect(200);
    expect(zip.headers["content-type"]).toContain("zip");
    const body = (zip.body as Buffer).toString("latin1");
    expect(body).toContain("applications.xlsx");
    expect(body).toContain("resumes/Backend Engineer/Ayesha Baloch.pdf");

    await admin.get("/api/admin/applications/resumes.zip?type=training").expect(404);
    await candidate.get("/api/admin/applications/export").expect(403);

    const people = await admin.get("/api/admin/candidates/export?format=csv&resume=yes").expect(200);
    expect(people.text).toContain("ayesha@test.pk");
    expect((await admin.get("/api/admin/candidates?resume=no").expect(200)).body.total).toBe(0);
  });
});

describe("application share links", () => {
  it("gives each application a read-only link that can be renewed and expires after 30 days", async () => {
    const list = await admin.get("/api/admin/applications").expect(200);
    const item = list.body.items[0];
    expect(item.shareToken).toMatch(/^[\w-]{20,}$/);
    expect(new Date(item.shareExpiresAt).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);

    const shared = await request(app).get(`/api/shared/applications/${item.shareToken}`).expect(200);
    expect(shared.body.candidate.email).toBe(item.candidate.email);
    expect(shared.body.opportunity.title).toBe(item.opportunity.title);
    expect(shared.body).not.toHaveProperty("history");
    expect(shared.headers["x-robots-tag"]).toContain("noindex");
    const pdf = await request(app).get(`/api/shared/applications/${item.shareToken}/resume`).expect(200);
    expect(pdf.headers["content-disposition"]).toMatch(/^inline/);

    const renewed = await admin.post(`/api/admin/applications/${item.id}/share-link`).expect(200);
    expect(renewed.body.shareToken).not.toBe(item.shareToken);
    await request(app).get(`/api/shared/applications/${item.shareToken}`).expect(404);

    // Age the link past 30 days: the public page refuses it, the admin list renews it.
    const { ApplicationModel } = await import("../src/models");
    await ApplicationModel.updateOne({ _id: item.id }, { $set: { shareTokenAt: new Date(Date.now() - 31 * 86_400_000) } });
    await request(app).get(`/api/shared/applications/${renewed.body.shareToken}`).expect(410);
    const again = await admin.get("/api/admin/applications").expect(200);
    const fresh = again.body.items.find((a: { id: string }) => a.id === item.id);
    expect(fresh.shareToken).not.toBe(renewed.body.shareToken);
    await request(app).get(`/api/shared/applications/${fresh.shareToken}`).expect(200);
    await request(app).get("/api/shared/applications/not-a-real-token-value-here").expect(404);
  });
});

describe("announcements", () => {
  it("lets admins publish, schedule, switch off and delete site-wide banners", async () => {
    await candidate.post("/api/admin/announcements").send({ message: "Hi there" }).expect(403);
    await admin.post("/api/admin/announcements").send({ message: "x" }).expect(400);
    await admin.post("/api/admin/announcements").send({ message: "Bad link", linkUrl: "javascript:alert(1)" }).expect(400);

    const live = await admin
      .post("/api/admin/announcements")
      .send({ type: "warning", title: "Heads up", message: "Portal maintenance on Sunday", linkUrl: "/jobs", linkLabel: "See jobs" })
      .expect(201);
    expect(live.body.live).toBe(true);
    const later = await admin
      .post("/api/admin/announcements")
      .send({ message: "Next month only", startsAt: new Date(Date.now() + 30 * 86_400_000).toISOString() })
      .expect(201);
    expect(later.body.live).toBe(false);

    let pub = await request(app).get("/api/announcements").expect(200);
    expect(pub.body.map((a: { id: string }) => a.id)).toEqual([live.body.id]);
    expect(pub.body[0].type).toBe("warning");

    await admin.patch(`/api/admin/announcements/${live.body.id}/active`).send({ active: false }).expect(200);
    pub = await request(app).get("/api/announcements").expect(200);
    expect(pub.body).toEqual([]);

    await admin.delete(`/api/admin/announcements/${live.body.id}`).expect(204);
    await admin.delete(`/api/admin/announcements/${later.body.id}`).expect(204);
    expect((await admin.get("/api/admin/announcements").expect(200)).body).toEqual([]);
  });
});

describe("partner API", () => {
  let secret: string;
  let keyId: string;

  it("rejects requests without a valid key", async () => {
    await request(app).get("/api/partner/v1/jobs").expect(401);
    await request(app).get("/api/partner/v1/jobs").set("X-API-Key", "dbz_live_nope").expect(401);
    await request(app).get("/api/partner/v1/openapi.json").expect(200);
  });

  it("issues a key once and serves IT-only jobs with every requested field", async () => {
    const created = await admin.post("/api/admin/api-keys").send({ name: "IndusTech", partnerSlug: "industechconnect" }).expect(201);
    secret = created.body.secret;
    keyId = created.body.key.id;
    expect(secret).toMatch(/^dbz_live_/);
    const keys = await admin.get("/api/admin/api-keys").expect(200);
    expect(JSON.stringify(keys.body)).not.toContain(secret);

    const res = await request(app).get("/api/partner/v1/jobs").set("X-API-Key", secret).expect(200);
    const titles = res.body.data.map((j: { title: string }) => j.title);
    expect(titles).toContain("Backend Engineer");
    expect(titles).not.toContain("Receptionist"); // non-IT
    expect(titles).not.toContain("Old Role"); // expired
    expect(titles).not.toContain("Hidden Draft Role");

    const job = res.body.data.find((j: { title: string }) => j.title === "Backend Engineer");
    // The 15 fields IndusTech asked for.
    expect(job).toMatchObject({
      title: "Backend Engineer",
      location: { country: "Pakistan", city: "Quetta" },
      employer_name: "DigiBizz Balochistan",
      organization_name: "DigiBizz Balochistan",
      organization: { name: "DigiBizz Balochistan", type: "Government", verified: true },
      number_of_positions: 3,
      salary: { min: 150000, max: 250000, currency: "PKR" },
      gender: "any",
      age_limit: { min: 22, max: 40 },
      education: "Bachelor's (16 years)",
      qualification: "BS CS",
      experience: { min_years: 2, max_years: 5 },
      skills: ["Node.js", "TypeScript"],
      requirements: ["Node.js", "MongoDB"],
      contract_duration: "Permanent",
      benefits: ["Health insurance"],
      application_deadline: day(10),
      status: "open",
      category: "Government",
    });
    expect(job.description).toBeTruthy();
    expect(job.apply_link).toMatch(/\/opportunities\/.+\/apply\?ref=industechconnect$/);
    expect(res.body.meta).toMatchObject({ page: 1, total: 1, total_pages: 1 });

    const one = await request(app).get(`/api/partner/v1/jobs/${job.id}`).set("Authorization", `Bearer ${secret}`).expect(200);
    expect(one.body.data.slug).toBe(job.slug);
    await request(app).get(`/api/partner/v1/jobs/${job.slug}`).set("X-API-Key", secret).expect(200);
  });

  it("serves internships and trainings, and filters by status", async () => {
    const interns = await request(app).get("/api/partner/v1/internships").set("X-API-Key", secret).expect(200);
    expect(interns.body.data[0]).toMatchObject({
      title: "Web Intern",
      description: expect.any(String),
      duration: "3 months",
      eligibility: "Final year students",
      application_deadline: day(10),
      organization_name: "DigiBizz Balochistan",
      location: { city: "Quetta" },
      apply_link: expect.stringMatching(/\/apply\?ref=industechconnect$/),
    });

    const trainings = await request(app).get("/api/partner/v1/trainings").set("X-API-Key", secret).expect(200);
    expect(trainings.body.data[0]).toMatchObject({
      title: "Freelancing Bootcamp",
      description: expect.any(String),
      eligibility: null,
      duration: "4 weeks",
      application_deadline: day(10),
      organization_name: "DigiBizz Balochistan",
      apply_link: expect.stringMatching(/\/apply\?ref=industechconnect$/),
      fee: { amount: 0, is_free: true },
    });

    const programs = await request(app).get("/api/partner/v1/programs").set("X-API-Key", secret).expect(200);
    expect(programs.body.data[0]).toMatchObject({
      title: "Full-Stack Web Course",
      description: expect.any(String),
      eligibility: "Age 18-35, intermediate or above",
      duration: "6 months",
      application_deadline: day(10),
      organization_name: "DigiBizz Balochistan",
      apply_link: expect.stringMatching(/\/apply\?ref=industechconnect$/),
    });

    const expired = await request(app).get("/api/partner/v1/jobs?status=expired").set("X-API-Key", secret).expect(200);
    expect(expired.body.data.map((j: { title: string }) => j.title)).toEqual(["Old Role"]);

    const later = await request(app).get(`/api/partner/v1/jobs?updated_since=${day(1)}`).set("X-API-Key", secret).expect(200);
    expect(later.body.data).toEqual([]);
  });

  it("tracks usage and stops working once revoked", async () => {
    const usage = await admin.get(`/api/admin/api-keys/${keyId}/usage`).expect(200);
    expect(usage.body.at(-1).count).toBeGreaterThan(0);
    await admin.post(`/api/admin/api-keys/${keyId}/revoke`).expect(200);
    await request(app).get("/api/partner/v1/jobs").set("X-API-Key", secret).expect(401);
  });

  it("enforces scopes", async () => {
    const created = await admin.post("/api/admin/api-keys").send({ name: "Jobs only", partnerSlug: "jobs-only", scopes: ["jobs"] }).expect(201);
    await request(app).get("/api/partner/v1/trainings").set("X-API-Key", created.body.secret).expect(403);
    await request(app).get("/api/partner/v1/jobs").set("X-API-Key", created.body.secret).expect(200);
  });
});
